// The rules with no database or sign-in involved, one at a time.
import { createMessageBatch, env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../../src/index.js";
import { parseOrderCsv } from "../../src/imports.js";
import { startReport } from "../../src/report-workflow.js";
import { mapWorkflowStatusToMcpTask } from "../../src/tasks.js";
import { parseTier, tenantKey, tenantObjectName } from "../../src/tenant.js";
import { orderDate } from "../../src/validation.js";

afterEach(() => vi.useRealTimers());

describe("CSV rows", () => {
  const header = "customer_id,order_date,product_id,quantity";

  it("accepts Windows line endings, spaces, blank lines and a capitalised header", () => {
    const parsed = parseOrderCsv(`Customer_ID, Order_Date, Product_ID, Quantity\r\n cust-1 ,2026-01-01, p1 , 2\r\n\r\n`);
    expect(parsed).toEqual({
      ok: true,
      rows: [{ rowNumber: 1, customerId: "cust-1", orderDate: "2026-01-01", productId: "p1", quantity: 2 }],
    });
  });

  it.each([
    ["an empty quantity", "c1,2026-01-01,p1,", "invalid quantity"],
    ["a fraction", "c1,2026-01-01,p1,1.5", "invalid quantity"],
    ["a date that doesn't exist", "c1,2026-02-30,p1,1", "invalid orderDate"],
    ["a missing column", "c1,2026-01-01,p1", "4 comma-separated columns"],
  ])("refuses %s", (_name, row, message) => {
    const parsed = parseOrderCsv(`${header}\n${row}`);
    expect(!parsed.ok && parsed.error).toContain(message);
  });
});

it("accepts a leap day only in a leap year, and nothing over a year ahead", () => {
  expect(orderDate.safeParse("2024-02-29").success).toBe(true);
  expect(orderDate.safeParse("2026-02-29").success).toBe(false);
  expect(orderDate.safeParse(`${new Date().getUTCFullYear() + 2}-12-31`).success).toBe(false);
});

describe("company names and tiers", () => {
  it("won't build a key or object name without a company", () => {
    expect(() => tenantKey("", "settings")).toThrow();
    expect(() => tenantObjectName("")).toThrow();
  });

  it.each([null, "", "not json", '{"tier":"gold"}', '{"tier":["enterprise"]}'])("treats tier %j as shared", (metadata) => {
    expect(parseTier(metadata)).toBe("shared");
  });
});

it.each([
  ["queued", "working"],
  ["running", "working"],
  ["waiting", "input_required"],
  ["complete", "completed"],
  ["errored", "failed"],
  ["terminated", "cancelled"],
])("shows a Workflow that is %s as a task that is %s", (workflow, task) => {
  expect(mapWorkflowStatusToMcpTask(workflow)).toBe(task);
});

describe("the UserState object's draft", () => {
  const newUser = () => env.USER_STATE.get(env.USER_STATE.newUniqueId());

  it("adds to the same product, and refuses more than an order can hold", async () => {
    const user = newUser();
    await user.addToDraft({ productId: "p1", quantity: 6000 });
    expect((await user.addToDraft({ productId: "p1", quantity: 6000 })).ok).toBe(false);
    expect((await user.getDraft())?.items).toEqual([{ productId: "p1", quantity: 6000 }]);
  });

  it("can be taken once, even by two submits at the same moment", async () => {
    const user = newUser();
    await user.addToDraft({ productId: "p1", quantity: 1 });
    const draft = await user.getDraft();
    const taken = await Promise.all([user.takeDraft(draft!.updatedAt), user.takeDraft(draft!.updatedAt)]);
    expect(taken.filter(Boolean)).toHaveLength(1);
  });

  it("comes back after a failed order, but never replaces a newer draft", async () => {
    const user = newUser();
    await user.addToDraft({ productId: "old", quantity: 1 });
    const old = (await user.getDraft())!;
    await user.takeDraft(old.updatedAt);
    await user.restoreDraft(old);
    expect((await user.getDraft())?.items[0].productId).toBe("old");
    await user.takeDraft(old.updatedAt);
    await user.addToDraft({ productId: "new", quantity: 1 });
    await user.restoreDraft(old);
    expect((await user.getDraft())?.items).toEqual([{ productId: "new", quantity: 1 }]);
  });

  it("is deleted by its alarm after a day, and not before", async () => {
    const user = newUser();
    await user.addToDraft({ productId: "p1", quantity: 1 });
    await runDurableObjectAlarm(user);
    expect(await user.getDraft()).not.toBeNull();
    await runInDurableObject(user, async (_object, state) => {
      const draft = await state.storage.get<{ updatedAt: string }>("draft_order");
      const yesterday = new Date(Date.now() - 25 * 3_600_000).toISOString();
      await state.storage.put("draft_order", { ...draft, updatedAt: yesterday });
      await state.storage.setAlarm(Date.now() + 60_000);
    });
    expect(await runDurableObjectAlarm(user)).toBe(true);
    expect(await user.getDraft()).toBeNull();
  });
});

describe("starting a report", () => {
  const envelope = { orgId: "org-a", userId: "u1", requestId: "r", tier: "shared" as const };
  const withWorkflow = (create: () => Promise<unknown>) =>
    ({ ...env, SETTINGS: env.SETTINGS, SALES_REPORT_WORKFLOW: { create } }) as unknown as Env;

  it("never overwrites the status of a report that finishes first", async () => {
    const key = "org:org-a:report:RPT-0000FA57";
    // A Workflow so fast that it is waiting for approval before create() returns.
    const fast = withWorkflow(() => env.SETTINGS.put(key, JSON.stringify({ status: "waiting_approval" })));
    await startReport(fast, envelope, "RPT-0000FA57", 2026);
    expect(await env.SETTINGS.get(key, "json")).toEqual({ status: "waiting_approval" });
  });

  it("leaves nothing behind when the Workflow can't start", async () => {
    const broken = withWorkflow(() => Promise.reject(new Error("no Workflow")));
    await expect(startReport(broken, envelope, "RPT-0000DEAD", 2026)).rejects.toThrow("no Workflow");
    expect(await env.SETTINGS.get("org:org-a:report:RPT-0000DEAD")).toBeNull();
  });
});

it("refuses a queue it doesn't know, instead of treating its messages as orders", async () => {
  const batch = createMessageBatch<never>("order-imports-step-16-v2", []);
  await expect(worker.queue(batch, env)).rejects.toThrow("unexpected queue");
});
