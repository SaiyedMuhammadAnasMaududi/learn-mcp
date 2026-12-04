import {
  inputRequired,
  type CallToolResult,
  type InputRequiredResult,
  type McpServer,
} from "@modelcontextprotocol/server";
import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { forTenant, resolveTenantDb, type TenantDbExecutor } from "./db.js";
import { auditLog } from "./security.js";
import { tenantKey, tenantObjectName, type TenantContext } from "./tenant.js";

export type PlanId = "free" | "pro" | "team";

export const PLAN_LIMITS: Record<PlanId, { name: string; limit: number; priceUsd: number }> = {
  free: { name: "Free", limit: 100, priceUsd: 0 },
  pro: { name: "Pro", limit: 5000, priceUsd: 49 },
  team: { name: "Team", limit: 25000, priceUsd: 149 },
};

/** Tools that must stay reachable when a company is over its limit, so it can upgrade. */
export const BILLING_TOOL_NAMES = new Set(["get_my_plan", "upgrade_plan"]);

/** Stripe's own recommended window for rejecting replayed webhook deliveries. */
export const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 300;

function isPlanId(value: unknown): value is PlanId {
  return value === "free" || value === "pro" || value === "team";
}

// ---------------------------------------------------------------------------
// Usage metering: one Durable Object per company, so concurrent calls are
// serialized and can never push a company past its limit.
// ---------------------------------------------------------------------------

export class CompanyUsage extends DurableObject<Env> {
  private monthKey(): string {
    return `usage:${new Date().toISOString().slice(0, 7)}`;
  }

  async recordAndCheck(plan: PlanId): Promise<{
    allowed: boolean;
    used: number;
    limit: number;
  }> {
    const key = this.monthKey();
    const limit = PLAN_LIMITS[plan].limit;
    const current = (await this.ctx.storage.get<number>(key)) ?? 0;
    if (current >= limit) {
      return { allowed: false, used: current, limit };
    }
    const next = current + 1;
    await this.ctx.storage.put(key, next);
    return { allowed: true, used: next, limit };
  }

  async getUsage(): Promise<number> {
    return (await this.ctx.storage.get<number>(this.monthKey())) ?? 0;
  }
}

// ---------------------------------------------------------------------------
// Plan storage. Neon (company_subscriptions) is the source of truth; KV keeps a
// per-company copy so the hot path (every MCP request) never queries Postgres.
// ---------------------------------------------------------------------------

export async function getCompanyPlan(
  kv: KVNamespace,
  orgId: string,
): Promise<PlanId> {
  const stored = await kv.get<string>(tenantKey(orgId, "plan"));
  if (stored === "pro" || stored === "team") return stored;
  return "free";
}

export async function setCompanyPlan(
  kv: KVNamespace,
  orgId: string,
  plan: PlanId,
): Promise<void> {
  await kv.put(tenantKey(orgId, "plan"), plan);
}

export interface SubscriptionChange {
  orgId: string;
  planId: PlanId;
  status: string;
  eventId: string;
  /** Stripe's event.created, in seconds. Used to drop out-of-order events. */
  eventCreated: number;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
}

export type ApplyOutcome = "applied" | "duplicate" | "stale";

/**
 * Apply one subscription change idempotently.
 * - A duplicate delivery (same event id) is skipped.
 * - An event older than the last one applied to that company is skipped, so
 *   a late "subscription.updated" can never undo a newer cancellation.
 * The write runs inside the company's own tenant transaction (RLS applies).
 */
export async function applySubscriptionChange(
  kv: KVNamespace,
  db: TenantDbExecutor,
  change: SubscriptionChange,
): Promise<ApplyOutcome> {
  const seenKey = tenantKey(change.orgId, "stripe-event", change.eventId);
  if (await kv.get(seenKey)) return "duplicate";

  const rows = await forTenant(db, change.orgId, (tx) =>
    tx.query(
      `INSERT INTO company_subscriptions
         (org_id, plan_id, stripe_customer_id, stripe_subscription_id, status,
          last_stripe_event_at, last_stripe_event_id, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
       ON CONFLICT (org_id) DO UPDATE SET
         plan_id = EXCLUDED.plan_id,
         stripe_customer_id = COALESCE(EXCLUDED.stripe_customer_id, company_subscriptions.stripe_customer_id),
         stripe_subscription_id = COALESCE(EXCLUDED.stripe_subscription_id, company_subscriptions.stripe_subscription_id),
         status = EXCLUDED.status,
         last_stripe_event_at = EXCLUDED.last_stripe_event_at,
         last_stripe_event_id = EXCLUDED.last_stripe_event_id,
         updated_at = NOW()
       WHERE company_subscriptions.last_stripe_event_at <= EXCLUDED.last_stripe_event_at
         AND company_subscriptions.last_stripe_event_id IS DISTINCT FROM EXCLUDED.last_stripe_event_id
       RETURNING plan_id`,
      [
        change.orgId,
        change.planId,
        change.stripeCustomerId,
        change.stripeSubscriptionId,
        change.status,
        change.eventCreated,
        change.eventId,
      ],
    ),
  );

  // Remember the event for 30 days (longer than Stripe's 3-day retry window).
  await kv.put(seenKey, "1", { expirationTtl: 60 * 60 * 24 * 30 });
  if (rows.length === 0) return "stale";

  await setCompanyPlan(kv, change.orgId, change.planId);
  return "applied";
}

// ---------------------------------------------------------------------------
// Stripe webhook
// ---------------------------------------------------------------------------

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * Verify a Stripe-Signature header (t=...,v1=...[,v1=...]).
 * Rejects deliveries outside the tolerance window (replays), accepts any of
 * several v1 signatures (Stripe sends more than one while a secret rotates),
 * and compares in constant time with crypto.subtle.verify.
 */
export async function verifyStripeWebhookSignature(
  payload: string,
  sigHeader: string | null,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = STRIPE_SIGNATURE_TOLERANCE_SECONDS,
): Promise<boolean> {
  if (!sigHeader || !secret) return false;
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of sigHeader.split(",")) {
    const [k, v] = part.trim().split("=", 2);
    if (k === "t") timestamp = Number(v);
    if (k === "v1" && v) signatures.push(v);
  }
  if (timestamp === null || !Number.isFinite(timestamp) || signatures.length === 0) {
    return false;
  }
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signed = new TextEncoder().encode(`${timestamp}.${payload}`);
  for (const sig of signatures) {
    const bytes = hexToBytes(sig);
    if (bytes && (await crypto.subtle.verify("HMAC", key, bytes, signed))) {
      return true;
    }
  }
  return false;
}

interface StripeEvent {
  id?: string;
  type?: string;
  created?: number;
  data?: {
    object?: {
      id?: string;
      customer?: string | null;
      subscription?: string | null;
      status?: string;
      payment_status?: string;
      metadata?: Record<string, string>;
    };
  };
}

/** Turn a verified Stripe event into a plan change, or null if we ignore it. */
export function subscriptionChangeFromEvent(event: StripeEvent): SubscriptionChange | null {
  const obj = event.data?.object;
  const orgId = obj?.metadata?.orgId;
  if (!event.id || !event.created || !obj || !orgId) return null;
  const planFromMetadata = obj.metadata?.planId;

  switch (event.type) {
    case "checkout.session.completed": {
      if (obj.payment_status && obj.payment_status !== "paid") return null;
      if (!isPlanId(planFromMetadata)) return null;
      return {
        orgId,
        planId: planFromMetadata,
        status: "active",
        eventId: event.id,
        eventCreated: event.created,
        stripeCustomerId: obj.customer ?? null,
        stripeSubscriptionId: obj.subscription ?? null,
      };
    }
    case "customer.subscription.updated": {
      if (!isPlanId(planFromMetadata)) return null;
      const live = obj.status === "active" || obj.status === "trialing";
      return {
        orgId,
        planId: live ? planFromMetadata : "free",
        status: obj.status ?? "unknown",
        eventId: event.id,
        eventCreated: event.created,
        stripeCustomerId: obj.customer ?? null,
        stripeSubscriptionId: obj.id ?? null,
      };
    }
    case "customer.subscription.deleted":
      return {
        orgId,
        planId: "free",
        status: "canceled",
        eventId: event.id,
        eventCreated: event.created,
        stripeCustomerId: obj.customer ?? null,
        stripeSubscriptionId: obj.id ?? null,
      };
    default:
      return null;
  }
}

/** Look up a company's tier in D1 so the webhook writes to the right Neon database. */
async function tierForOrg(env: Env, orgId: string): Promise<"shared" | "enterprise" | null> {
  const row = await env.AUTH_DB.prepare(
    "SELECT metadata FROM organization WHERE id = ?1 LIMIT 1",
  )
    .bind(orgId)
    .first<{ metadata: string | null }>();
  if (!row) return null;
  try {
    const parsed = row.metadata ? (JSON.parse(row.metadata) as { tier?: unknown }) : {};
    return parsed.tier === "enterprise" ? "enterprise" : "shared";
  } catch {
    return "shared";
  }
}

export async function handleStripeWebhook(
  request: Request,
  env: Env,
  dbForTier: (tier: "shared" | "enterprise") => TenantDbExecutor = (tier) =>
    resolveTenantDb(env, { tier }),
): Promise<Response> {
  const rawBody = await request.text();
  const valid = await verifyStripeWebhookSignature(
    rawBody,
    request.headers.get("Stripe-Signature"),
    env.STRIPE_WEBHOOK_SECRET ?? "",
  );
  if (!valid) {
    return new Response("Invalid Stripe signature.", { status: 400 });
  }

  let event: StripeEvent;
  try {
    event = JSON.parse(rawBody) as StripeEvent;
  } catch {
    return new Response("Malformed event.", { status: 400 });
  }

  const change = subscriptionChangeFromEvent(event);
  if (!change) {
    // Acknowledge events we don't act on, so Stripe stops retrying them.
    return Response.json({ received: true, ignored: event.type ?? "unknown" });
  }

  // The orgId comes from metadata that only this server wrote (when it created
  // the Checkout Session for the signed-in company) and the payload is signed,
  // but we still refuse a company that doesn't exist.
  const tier = await tierForOrg(env, change.orgId);
  if (!tier) {
    return Response.json({ received: true, ignored: "unknown_company" });
  }

  const outcome = await applySubscriptionChange(env.SETTINGS, dbForTier(tier), change);
  auditLog({
    orgId: change.orgId,
    userId: "service:stripe-webhook",
    tool: "stripe_webhook",
    outcome: "ok",
    detail: { eventId: change.eventId, type: event.type, plan: change.planId, outcome },
  });
  return Response.json({ received: true, outcome });
}

// ---------------------------------------------------------------------------
// Stripe Checkout (test mode only)
// ---------------------------------------------------------------------------

export function isStripeTestKey(key: string | undefined): key is string {
  return !!key && (key.startsWith("sk_test_") || key.startsWith("rk_test_"));
}

export async function createCheckoutSession(
  env: Env,
  opts: { orgId: string; userId: string; planId: Exclude<PlanId, "free">; origin: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ id: string; url: string }> {
  const key = env.STRIPE_SECRET_KEY;
  if (!isStripeTestKey(key)) {
    throw new Error("Stripe is not configured in test mode (STRIPE_SECRET_KEY must start with sk_test_).");
  }
  const plan = PLAN_LIMITS[opts.planId];
  const form = new URLSearchParams({
    mode: "subscription",
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": String(plan.priceUsd * 100),
    "line_items[0][price_data][recurring][interval]": "month",
    "line_items[0][price_data][product_data][name]": `Stockroom ${plan.name}`,
    success_url: `${opts.origin}/billing/success`,
    cancel_url: `${opts.origin}/billing/cancelled`,
    client_reference_id: opts.orgId,
    // The company and plan travel in metadata on both the session and the
    // subscription, so every later webhook can be tied back to one company.
    "metadata[orgId]": opts.orgId,
    "metadata[planId]": opts.planId,
    "metadata[userId]": opts.userId,
    "subscription_data[metadata][orgId]": opts.orgId,
    "subscription_data[metadata][planId]": opts.planId,
  });

  const res = await fetchImpl("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form,
  });
  const body = (await res.json()) as { id?: string; url?: string; error?: { message?: string } };
  if (!res.ok || !body.id || !body.url) {
    throw new Error(`Stripe refused the Checkout Session: ${body.error?.message ?? res.status}`);
  }
  return { id: body.id, url: body.url };
}

function clientSupportsUrlElicitation(envelope: unknown): boolean {
  if (!envelope || typeof envelope !== "object") return false;
  for (const [key, value] of Object.entries(envelope)) {
    if (!key.endsWith("clientCapabilities") || !value || typeof value !== "object") continue;
    const elicitation = (value as { elicitation?: unknown }).elicitation;
    if (elicitation && typeof elicitation === "object" && "url" in elicitation) {
      return true;
    }
  }
  return false;
}

interface BillingToolContext {
  mcpReq: { inputResponses?: Record<string, unknown>; envelope?: unknown };
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

export function registerBillingTools(
  server: McpServer,
  env: Env,
  tenant: TenantContext,
  origin: string,
  fetchImpl: typeof fetch = fetch,
): void {
  server.registerTool(
    "get_my_plan",
    {
      title: "Get Company Plan & Usage",
      description:
        "Show your company's active plan and this month's MCP call usage against its limit. To upgrade, use upgrade_plan.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const plan = await getCompanyPlan(env.SETTINGS, tenant.orgId);
      const usageStub = env.COMPANY_USAGE.get(
        env.COMPANY_USAGE.idFromName(tenantObjectName(tenant.orgId)),
      );
      const used = await usageStub.getUsage();
      const info = PLAN_LIMITS[plan];

      return {
        content: [
          {
            type: "text",
            text: `Plan: ${info.name} (${used}/${info.limit} calls this month).${plan === "free" ? " An admin can upgrade with upgrade_plan." : ""}`,
          },
        ],
        structuredContent: {
          orgId: tenant.orgId,
          plan,
          used,
          limit: info.limit,
        },
      };
    },
  );

  server.registerTool(
    "upgrade_plan",
    {
      title: "Upgrade Company Plan (Admin Only)",
      description:
        "Start a Stripe Checkout (test mode) to upgrade your company to Pro or Team. Payment happens on Stripe's page, outside the chat; the plan changes only after Stripe confirms it. Requires 'admin' or 'owner'.",
      inputSchema: z.object({
        planId: z.enum(["pro", "team"]),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ planId }, ctx: BillingToolContext): Promise<CallToolResult | InputRequiredResult> => {
      if (tenant.role !== "admin" && tenant.role !== "owner") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "403 Forbidden: only company admins or owners can change the plan.",
            },
          ],
        };
      }

      // Second round of the URL elicitation: the user has been to Stripe.
      if (ctx.mcpReq.inputResponses && "checkout" in ctx.mcpReq.inputResponses) {
        return {
          content: [
            {
              type: "text",
              text: "Thanks. Your plan changes as soon as Stripe confirms the payment (usually within seconds). Check it with get_my_plan.",
            },
          ],
        };
      }

      // Stripe is optional in this bootcamp: without a key the server still
      // runs, meters usage and enforces limits; it just can't take payment.
      if (!env.STRIPE_SECRET_KEY) {
        return {
          content: [
            {
              type: "text",
              text: `Online payment isn't set up on this server yet, so your company stays on its current plan. Plans: Pro ($${PLAN_LIMITS.pro.priceUsd}/month, ${PLAN_LIMITS.pro.limit} calls) and Team ($${PLAN_LIMITS.team.priceUsd}/month, ${PLAN_LIMITS.team.limit} calls). Check usage with get_my_plan.`,
            },
          ],
          structuredContent: { planId, checkoutAvailable: false },
        };
      }

      let session: { id: string; url: string };
      try {
        session = await createCheckoutSession(
          env,
          { orgId: tenant.orgId, userId: tenant.userId, planId, origin },
          fetchImpl,
        );
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: (err as Error).message }],
        };
      }

      const message = `Upgrade ${tenant.orgId} to ${PLAN_LIMITS[planId].name} ($${PLAN_LIMITS[planId].priceUsd}/month, Stripe test mode). Payment details are entered on Stripe's page, never in the chat.`;

      // Payment is sensitive, so it goes through URL-mode elicitation: the
      // client opens Stripe's page itself and the model never sees card data.
      if (clientSupportsUrlElicitation(ctx.mcpReq.envelope)) {
        return inputRequired({
          inputRequests: {
            checkout: {
              method: "elicitation/create",
              params: {
                mode: "url",
                message,
                url: session.url,
                elicitationId: session.id,
              },
            },
          },
        });
      }

      // Fallback for clients without URL elicitation: hand the user the link.
      return {
        content: [
          {
            type: "text",
            text: `${message}\n\nOpen this link to pay: ${session.url}\n\nAfterwards, check the new plan with get_my_plan.`,
          },
        ],
        structuredContent: { checkoutUrl: session.url, sessionId: session.id, planId },
      };
    },
  );
}

/**
 * Meter one MCP request against the company's plan. Only tools/call counts
 * (listing tools is free), and the billing tools are never blocked, so a
 * company over its limit can still see its plan and upgrade.
 * Returns a JSON-RPC response to send instead, or null to continue.
 */
export async function meterRequest(
  request: Request,
  env: Env,
  orgId: string,
): Promise<Response | null> {
  let body: { id?: unknown; method?: unknown; params?: { name?: unknown } };
  try {
    body = (await request.clone().json()) as typeof body;
  } catch {
    return null; // Not JSON: let the MCP handler return its own error.
  }
  if (body.method !== "tools/call") return null;
  if (typeof body.params?.name === "string" && BILLING_TOOL_NAMES.has(body.params.name)) {
    return null;
  }

  const plan = await getCompanyPlan(env.SETTINGS, orgId);
  const usage = await env.COMPANY_USAGE.get(
    env.COMPANY_USAGE.idFromName(tenantObjectName(orgId)),
  ).recordAndCheck(plan);
  if (usage.allowed) return null;

  // Answer as a tool error, which every client shows to the model and user.
  return Response.json({
    jsonrpc: "2.0",
    id: body.id ?? null,
    result: {
      isError: true,
      content: [
        {
          type: "text",
          text: `Monthly limit reached: ${usage.used}/${usage.limit} calls on the ${PLAN_LIMITS[plan].name} plan. An admin can upgrade with upgrade_plan; get_my_plan still works.`,
        },
      ],
    },
  });
}
