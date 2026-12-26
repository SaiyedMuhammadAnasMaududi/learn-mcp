import { createExecutionContext, createMessageBatch, env, getQueueResult, introspectWorkflowInstance } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { TenantDbExecutor } from "../src/db.js";
import { handleImportQueue, processImportBatch, recordFailedRows, type ImportQueueMessage } from "../src/imports.js";
import { applyAuthMigrations } from "./helpers.js";

const setRole = (userId: string, role: string) =>
  env.AUTH_DB.prepare("UPDATE member SET role = ?2 WHERE userId = ?1").bind(userId, role).run();
const removeUser = (userId: string) =>
  env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1").bind(userId).run();
const envelope = (userId: string) => ({ orgId: "org-a", userId, requestId: "r1", tier: "shared" as const });

beforeAll(applyAuthMigrations);
beforeEach(async () => {
  const now = new Date().toISOString();
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare("DELETE FROM member"),
    env.AUTH_DB.prepare("INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES ('org-a', 'A', 'a', ?1)").bind(now),
    env.AUTH_DB.prepare("INSERT OR IGNORE INTO user (id, name, email, createdAt, updatedAt) VALUES ('u-max', 'Max', 'max@a.test', ?1, ?1), ('u-ada', 'Ada', 'ada@a.test', ?1, ?1)").bind(now),
    env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('1', 'org-a', 'u-max', 'member', ?1), ('2', 'org-a', 'u-ada', 'admin', ?1)").bind(now),
  ]);
});

describe("imports", () => {
  const message: ImportQueueMessage = {
    envelope: envelope("u-max"),
    importId: "IMP-0000000A",
    rows: [1, 2, 3].map((rowNumber) => ({
      rowNumber,
      customerId: "cust-kf",
      orderDate: "2026-01-01",
      productId: "prod-rice",
      quantity: 1,
    })),
  };

  /** Stub database that counts orders, and can do something after each one. */
  function stubDb(afterOrder: () => Promise<unknown> = async () => undefined) {
    const log = { orders: 0, closed: [] as unknown[][] };
    const db: TenantDbExecutor = {
      runInTenantTransaction: (_org, fn) =>
        fn({
          async query(sql, params = []) {
            if (sql.includes("INSERT INTO import_rows")) return [{ row_number: params[2] }];
            if (sql.includes("FROM customers")) return [{ id: "cust-kf", name: "KF" }];
            if (sql.includes("FROM products")) return [{ id: "prod-rice", catalog_price_cents: 100 }];
            if (sql.includes("INSERT INTO orders")) {
              log.orders++;
              await afterOrder();
            }
            if (sql.includes("errors_json ||")) log.closed.push([sql, ...params]);
            return [];
          },
        }),
    };
    return { db, log };
  }

  it("writes every row while the user keeps their place", async () => {
    const { db, log } = stubDb();
    expect(await processImportBatch(env, db, message)).toEqual({ stopped: false, processed: 3 });
    expect(log.orders).toBe(3);
  });

  it("stops at the next row when the user is removed mid-run, and says why", async () => {
    const { db, log } = stubDb(() => removeUser("u-max"));
    const result = await processImportBatch(env, db, message);
    expect(result).toMatchObject({ stopped: true, processed: 1 });
    expect(log.orders).toBe(1);
    expect(log.closed[0][0]).toContain("cancelled");
    expect(String(log.closed[0][3])).toContain("no longer in the company");
  });

  it("stops at the next row when an admin turns orders off mid-run", async () => {
    const off = JSON.stringify({ currency: "PKR", defaultPageSize: 10, allowOrderCreation: false });
    const { db, log } = stubDb(() => env.SETTINGS.put("org:org-a:settings", off));
    expect((await processImportBatch(env, db, message)).stopped).toBe(true);
    expect(log.orders).toBe(1);
    await env.SETTINGS.delete("org:org-a:settings");
  });

  it("drops a malformed message instead of running or retrying it", async () => {
    const bad = { ...message, rows: [{ ...message.rows[0], quantity: -5 }] };
    const batch = createMessageBatch<ImportQueueMessage>("order-imports-step-16-v2", [
      { id: "m1", timestamp: new Date(), attempts: 1, body: bad },
    ]);
    await handleImportQueue(batch, env);
    expect((await getQueueResult(batch, createExecutionContext())).explicitAcks).toEqual(["m1"]);
  });

  it("lets the clean-up service record failed rows, under its own name, and never order", async () => {
    const { db, log } = stubDb();
    await recordFailedRows(db, message);
    expect(log.orders).toBe(0);
    expect(log.closed[0]).toContain(3); // three rows failed
    expect(String(log.closed[0].at(-1))).toContain("service:import-cleanup");
  });
});

describe("sales report Workflow", () => {
  const summary = { order_count: 4, revenue_cents: 9900, year: 2026 };
  const statusOf = async (id: string) =>
    env.SETTINGS.get<{ status: string; stoppedReason?: string }>(`org:org-a:report:${id}`, "json");

  /** Start a report with a known summary, so no database is needed. */
  async function start(id: string, requester = "u-max", mocked = true) {
    const run = await introspectWorkflowInstance(env.SALES_REPORT_WORKFLOW, id);
    if (mocked) await run.modify((m) => m.mockStepResult({ name: "compute-annual-summary" }, summary));
    await env.SALES_REPORT_WORKFLOW.create({
      id,
      params: { envelope: envelope(requester), reportId: id, year: 2026 },
    });
    return run;
  }
  const approve = async (id: string) =>
    (await env.SALES_REPORT_WORKFLOW.get(id)).sendEvent({
      type: "report-approved",
      payload: { approvedBy: "u-ada", orgId: "org-a" },
    });

  it("publishes when the approver is still an admin", async () => {
    await using run = await start("RPT-00000001");
    await run.waitForStepResult({ name: "save-awaiting-approval" });
    await approve("RPT-00000001");
    await run.waitForStatus("complete");
    expect((await statusOf("RPT-00000001"))?.status).toBe("published");
  });

  it("publishes nothing when the approver is demoted mid-run", async () => {
    await using run = await start("RPT-00000002");
    await run.waitForStepResult({ name: "save-awaiting-approval" });
    await setRole("u-ada", "member"); // approved as an admin, demoted before the publish step
    await approve("RPT-00000002");
    await run.waitForStatus("errored");
    const report = await statusOf("RPT-00000002");
    expect(report?.status).toBe("stopped");
    expect(report?.stoppedReason).toContain("no longer an admin");
  });

  it("publishes nothing when the approver is removed mid-run", async () => {
    await using run = await start("RPT-00000003");
    await run.waitForStepResult({ name: "save-awaiting-approval" });
    await removeUser("u-ada");
    await approve("RPT-00000003");
    await run.waitForStatus("errored");
    expect((await statusOf("RPT-00000003"))?.status).toBe("stopped");
  });

  it("reads no sales for someone removed before the report ran", async () => {
    await removeUser("u-max");
    await using run = await start("RPT-00000004", "u-max", false);
    await run.waitForStatus("errored");
    expect((await statusOf("RPT-00000004"))?.stoppedReason).toContain("no longer in the company");
  });
});
