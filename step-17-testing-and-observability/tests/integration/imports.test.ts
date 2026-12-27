import { createMessageBatch, env } from "cloudflare:test";
import { expect, it } from "vitest";
import type { ImportQueueMessage } from "../../src/imports.js";
import worker from "../../src/index.js";
import { amna, bilal, chen, COMPANY_A, COMPANY_B, sql, useTestCompanies, waitFor } from "./world.js";

useTestCompanies();

const csv = [
  "customer_id,order_date,product_id,quantity",
  "cust-1,2026-07-01,prod-rice,1",
  "cust-1,2026-07-01,prod-none,1",
  "cust-1,2026-07-01,prod-tea,2",
].join("\n");
const july = { startDate: "2026-07-01", endDate: "2026-07-31" };

it("imports through the queue, reports the bad row, and never orders twice when a message repeats", async () => {
  const { structuredContent } = await bilal.confirm("bulk_import_orders", { csv });
  const { importId } = structuredContent;
  const status = await waitFor(
    () => bilal.get("get_import_status", { importId }),
    (s) => s.import.status === "completed",
  );
  expect(status.import).toMatchObject({ total_rows: 3, done_rows: 2, failed_rows: 1 });
  expect(status.rowErrors).toHaveLength(1);
  expect(status.rowErrors[0].error).toContain("prod-none");
  expect((await bilal.get("list_orders", july)).orders).toHaveLength(2);

  // Queues deliver at least once, so send the same message again.
  const message: ImportQueueMessage = {
    envelope: { orgId: COMPANY_A, userId: "bilal", requestId: "again", tier: "shared" },
    importId,
    rows: [
      { rowNumber: 1, customerId: "cust-1", orderDate: "2026-07-01", productId: "prod-rice", quantity: 1 },
      { rowNumber: 3, customerId: "cust-1", orderDate: "2026-07-01", productId: "prod-tea", quantity: 2 },
    ],
  };
  const deliver = (body: ImportQueueMessage) =>
    worker.queue(
      createMessageBatch<ImportQueueMessage>("order-imports-step-17-v2", [
        { id: crypto.randomUUID(), timestamp: new Date(), attempts: 2, body },
      ]),
      env,
    );
  await deliver(message);
  expect((await bilal.get("list_orders", july)).orders).toHaveLength(2);

  // The same message, forged to name another company or a colleague, orders nothing.
  await deliver({ ...message, envelope: { ...message.envelope, orgId: COMPANY_B, userId: "chen" } });
  await deliver({ ...message, envelope: { ...message.envelope, userId: "amna" }, rows: [{ ...message.rows[0], rowNumber: 9 }] });
  expect((await chen.get("list_orders", july)).orders).toEqual([]);
  expect((await amna.get("list_orders", july)).orders).toHaveLength(2);

  // Another company can't read the import, even with its ID.
  expect((await chen.call("get_import_status", { importId })).result.content[0].text).toContain("does not exist");
});

it("closes an import whose messages kept failing", async () => {
  await sql(COMPANY_A, "INSERT INTO imports (org_id, id, created_by, total_rows, status) VALUES ($1, 'IMP-0000DEAD', 'bilal', 1, 'queued')", [COMPANY_A]);
  const body: ImportQueueMessage = {
    envelope: { orgId: COMPANY_A, userId: "bilal", requestId: "dead", tier: "shared" },
    importId: "IMP-0000DEAD",
    rows: [{ rowNumber: 1, customerId: "cust-1", orderDate: "2026-08-01", productId: "prod-rice", quantity: 1 }],
  };
  await worker.queue(
    createMessageBatch<ImportQueueMessage>("order-imports-step-17-v2-dlq", [
      { id: "dead-1", timestamp: new Date(), attempts: 4, body },
    ]),
    env,
  );
  const status = await bilal.get("get_import_status", { importId: "IMP-0000DEAD" });
  expect(status.import).toMatchObject({ status: "failed", failed_rows: 1, done_rows: 0 });
  expect((await bilal.get("list_orders", { startDate: "2026-08-01", endDate: "2026-08-01" })).orders).toEqual([]);
});
