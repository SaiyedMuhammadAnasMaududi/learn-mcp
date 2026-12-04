import { env } from "cloudflare:test";
import type { McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import {
  applySubscriptionChange,
  getCompanyPlan,
  meterRequest,
  registerBillingTools,
  setCompanyPlan,
  subscriptionChangeFromEvent,
  verifyStripeWebhookSignature,
  type SubscriptionChange,
} from "../src/billing.js";
import type { DbTransaction, TenantDbExecutor } from "../src/db.js";
import { tenantObjectName, type TenantContext } from "../src/tenant.js";

const SECRET = "whsec_test_123";

async function sign(payload: string, ts: number, secret = SECRET): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${payload}`));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * In-memory stand-in for the company_subscriptions upsert. It applies the same
 * rule as the SQL WHERE clause (newer event, different id) and records which
 * tenant each write ran under, so the test can prove the write stayed in its
 * own company's transaction.
 */
function fakeSubscriptionsDb() {
  const rows = new Map<string, { plan: string; at: number; id: string }>();
  const tenantsUsed: string[] = [];
  const executor: TenantDbExecutor = {
    async runInTenantTransaction<T>(orgId: string, fn: (tx: DbTransaction) => Promise<T>) {
      tenantsUsed.push(orgId);
      const tx: DbTransaction = {
        async query(_sql: string, params?: unknown[]) {
          const [org, plan, , , , at, id] = params as [string, string, unknown, unknown, unknown, number, string];
          if (org !== orgId) throw new Error("RLS WITH CHECK violation");
          const current = rows.get(org);
          if (current && !(current.at <= at && current.id !== id)) return [];
          rows.set(org, { plan, at, id });
          return [{ plan_id: plan }];
        },
      };
      return fn(tx);
    },
  };
  return { executor, rows, tenantsUsed };
}

function change(over: Partial<SubscriptionChange>): SubscriptionChange {
  return {
    orgId: "org-bill-order", planId: "pro", status: "active", eventId: "evt_1",
    eventCreated: 1000, stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_1", ...over,
  };
}

type ToolHandler = (args: Record<string, unknown>, ctx: unknown) => Promise<{
  isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown>;
}>;

function captureTools(tenant: TenantContext, fetchImpl: typeof fetch, testEnv: Env = env) {
  const tools: Record<string, { config: { inputSchema: { shape: object } }; handler: ToolHandler }> = {};
  const fakeServer = {
    registerTool(name: string, config: { inputSchema: { shape: object } }, handler: ToolHandler) {
      tools[name] = { config, handler };
    },
  } as unknown as McpServer;
  registerBillingTools(fakeServer, testEnv, tenant, "https://stockroom.example.com", fetchImpl);
  return tools;
}

const admin: TenantContext = { orgId: "org-bill-a", userId: "u-admin", role: "admin", tier: "shared" };
const member: TenantContext = { ...admin, userId: "u-member", role: "member" };

describe("learn-mcp-step-20 billing, usage limits, and Stripe webhook", () => {
  it("tracks monthly usage per company in isolated CompanyUsage Durable Objects", async () => {
    const stubA = env.COMPANY_USAGE.get(env.COMPANY_USAGE.idFromName(tenantObjectName("org-bill-a")));
    const stubB = env.COMPANY_USAGE.get(env.COMPANY_USAGE.idFromName(tenantObjectName("org-bill-b")));
    const a1 = await stubA.recordAndCheck("free");
    expect(a1).toEqual({ allowed: true, used: 1, limit: 100 });
    expect(await stubB.getUsage()).toBe(0);
  });

  it("never lets concurrent calls pass the monthly limit", async () => {
    const stub = env.COMPANY_USAGE.get(env.COMPANY_USAGE.idFromName(tenantObjectName("org-bill-race")));
    const results = await Promise.all(Array.from({ length: 130 }, () => stub.recordAndCheck("free")));
    expect(results.filter((r) => r.allowed)).toHaveLength(100);
    expect(await stub.getUsage()).toBe(100);
  });

  it("verifies Stripe signatures, rejects replays outside the tolerance window, and accepts rotated secrets", async () => {
    const payload = JSON.stringify({ id: "evt_sig", type: "checkout.session.completed" });
    const now = 1_800_000_000;
    const good = await sign(payload, now);
    expect(await verifyStripeWebhookSignature(payload, `t=${now},v1=${good}`, SECRET, now)).toBe(true);
    expect(await verifyStripeWebhookSignature(payload, `t=${now},v1=bad`, SECRET, now)).toBe(false);
    expect(await verifyStripeWebhookSignature(`${payload} `, `t=${now},v1=${good}`, SECRET, now)).toBe(false);
    // Replayed 10 minutes later: refused even though the signature is valid.
    expect(await verifyStripeWebhookSignature(payload, `t=${now},v1=${good}`, SECRET, now + 600)).toBe(false);
    // During secret rotation Stripe sends one v1 per secret.
    const old = await sign(payload, now, "whsec_old");
    expect(await verifyStripeWebhookSignature(payload, `t=${now},v1=${old},v1=${good}`, SECRET, now)).toBe(true);
    expect(await verifyStripeWebhookSignature(payload, `t=${now},v1=${good}`, "", now)).toBe(false);
  });

  it("handles duplicate and out-of-order webhook events", async () => {
    const db = fakeSubscriptionsDb();
    const org = `org-bill-order-${crypto.randomUUID()}`;
    expect(await applySubscriptionChange(env.SETTINGS, db.executor,
      change({ orgId: org, eventId: "evt_up", eventCreated: 1000, planId: "pro" }))).toBe("applied");
    expect(await getCompanyPlan(env.SETTINGS, org)).toBe("pro");

    // Same event delivered again: skipped.
    expect(await applySubscriptionChange(env.SETTINGS, db.executor,
      change({ orgId: org, eventId: "evt_up", eventCreated: 1000, planId: "pro" }))).toBe("duplicate");

    // Cancellation arrives, then an OLDER update arrives late: the late one must not re-upgrade.
    expect(await applySubscriptionChange(env.SETTINGS, db.executor,
      change({ orgId: org, eventId: "evt_cancel", eventCreated: 3000, planId: "free", status: "canceled" }))).toBe("applied");
    expect(await applySubscriptionChange(env.SETTINGS, db.executor,
      change({ orgId: org, eventId: "evt_late", eventCreated: 2000, planId: "team" }))).toBe("stale");
    expect(await getCompanyPlan(env.SETTINGS, org)).toBe("free");
    expect(db.tenantsUsed.every((t) => t === org)).toBe(true);
  });

  it("maps Stripe events to plan changes and ignores unpaid or unrelated ones", () => {
    const base = { id: "evt_x", created: 10 };
    expect(subscriptionChangeFromEvent({ ...base, type: "checkout.session.completed",
      data: { object: { payment_status: "paid", metadata: { orgId: "o", planId: "team" } } } })?.planId).toBe("team");
    expect(subscriptionChangeFromEvent({ ...base, type: "checkout.session.completed",
      data: { object: { payment_status: "unpaid", metadata: { orgId: "o", planId: "team" } } } })).toBeNull();
    expect(subscriptionChangeFromEvent({ ...base, type: "customer.subscription.deleted",
      data: { object: { id: "sub", metadata: { orgId: "o", planId: "pro" } } } })?.planId).toBe("free");
    expect(subscriptionChangeFromEvent({ ...base, type: "customer.subscription.updated",
      data: { object: { status: "past_due", metadata: { orgId: "o", planId: "pro" } } } })?.planId).toBe("free");
    expect(subscriptionChangeFromEvent({ ...base, type: "invoice.paid",
      data: { object: { metadata: { orgId: "o" } } } })).toBeNull();
    expect(subscriptionChangeFromEvent({ ...base, type: "checkout.session.completed",
      data: { object: { payment_status: "paid", metadata: { planId: "pro" } } } })).toBeNull();
  });

  it("refuses an upgrade from a non-admin", async () => {
    let called = false;
    const tools = captureTools(member, (async () => { called = true; return new Response("{}"); }) as typeof fetch);
    const r = await tools.upgrade_plan.handler({ planId: "pro" }, { mcpReq: {} });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/403/);
    expect(called).toBe(false);
  });

  it("binds every Checkout Session to the caller's own company, never to tool input", async () => {
    let sent = new URLSearchParams();
    const fakeStripe = (async (_url: string, init: RequestInit) => {
      sent = new URLSearchParams(String(init.body));
      return Response.json({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" });
    }) as unknown as typeof fetch;
    const testEnv = { ...env, STRIPE_SECRET_KEY: "sk_test_fake" } as Env;
    const tools = captureTools(admin, fakeStripe, testEnv);

    // The tool takes no company or user ID at all.
    expect(Object.keys(tools.upgrade_plan.config.inputSchema.shape)).toEqual(["planId"]);

    const r = await tools.upgrade_plan.handler({ planId: "pro", orgId: "org-bill-b" }, { mcpReq: {} });
    expect(r.isError).not.toBe(true);
    expect(sent.get("metadata[orgId]")).toBe("org-bill-a");
    expect(sent.get("subscription_data[metadata][orgId]")).toBe("org-bill-a");
    expect(sent.get("client_reference_id")).toBe("org-bill-a");
    expect(r.structuredContent?.checkoutUrl).toBe("https://checkout.stripe.com/c/pay/cs_test_1");
  });

  it("uses URL-mode elicitation when the client supports it", async () => {
    const fakeStripe = (async () =>
      Response.json({ id: "cs_test_2", url: "https://checkout.stripe.com/c/pay/cs_test_2" })) as unknown as typeof fetch;
    const tools = captureTools(admin, fakeStripe, { ...env, STRIPE_SECRET_KEY: "sk_test_fake" } as Env);
    const r = (await tools.upgrade_plan.handler({ planId: "team" }, {
      mcpReq: { envelope: { "io.modelcontextprotocol/clientCapabilities": { elicitation: { url: {} } } } },
    })) as unknown as { inputRequests: { checkout: { params: { mode: string; url: string } } } };
    expect(r.inputRequests.checkout.params.mode).toBe("url");
    expect(r.inputRequests.checkout.params.url).toBe("https://checkout.stripe.com/c/pay/cs_test_2");
  });

  it("refuses live Stripe keys", async () => {
    const tools = captureTools(admin, fetch, { ...env, STRIPE_SECRET_KEY: "sk_live_nope" } as Env);
    const r = await tools.upgrade_plan.handler({ planId: "pro" }, { mcpReq: {} });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/test mode/);
  });

  it("works without Stripe: explains that payment isn't set up, without an error", async () => {
    let called = false;
    const noFetch = (async () => {
      called = true;
      return new Response("{}");
    }) as typeof fetch;
    const tools = captureTools(admin, noFetch, { ...env, STRIPE_SECRET_KEY: undefined } as Env);
    const r = await tools.upgrade_plan.handler({ planId: "pro" }, { mcpReq: {} });
    expect(r.isError).not.toBe(true);
    expect(r.content[0].text).toMatch(/isn't set up/);
    expect(called).toBe(false);
  });

  it("blocks tool calls over the limit but keeps billing tools and listing free", async () => {
    const org = `org-bill-limit-${crypto.randomUUID()}`;
    await setCompanyPlan(env.SETTINGS, org, "free");
    const stub = env.COMPANY_USAGE.get(env.COMPANY_USAGE.idFromName(tenantObjectName(org)));
    for (let i = 0; i < 100; i++) await stub.recordAndCheck("free");

    const req = (body: object) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify(body) });
    const blocked = await meterRequest(req({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "list_orders" } }), env, org);
    const json = (await blocked?.json()) as { id: number; result: { isError: boolean; content: { text: string }[] } };
    expect(json.id).toBe(7);
    expect(json.result.isError).toBe(true);
    expect(json.result.content[0].text).toMatch(/upgrade_plan/);

    expect(await meterRequest(req({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "upgrade_plan" } }), env, org)).toBeNull();
    expect(await meterRequest(req({ jsonrpc: "2.0", id: 9, method: "tools/list" }), env, org)).toBeNull();
  });
});
