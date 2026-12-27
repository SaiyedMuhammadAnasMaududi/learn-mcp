import { expect, it } from "vitest";
import { amna, bilal, chen, dina, useTestCompanies, waitFor } from "./world.js";

useTestCompanies();

const reportWhen = (person: typeof amna, runId: string, status: string) =>
  waitFor(
    () => person.get("get_report_status", { runId }),
    ({ report }) => report.status === status,
  );

it("reports the same total as the sales summary, then publishes when an admin approves", async () => {
  const { runId } = await bilal.get("start_sales_report", { year: 2026 });
  const { report } = await reportWhen(amna, runId, "waiting_approval");
  const { rows } = await amna.get("get_sales_summary", { groupBy: "month" });
  const total = rows.reduce((sum: number, r: { revenue_cents: string }) => sum + Number(r.revenue_cents), 0);
  expect(total).toBe(22900); // worked out by hand, without the cancelled order
  expect(report.summary).toMatchObject({ order_count: 3, revenue_cents: total });

  // A member can't publish, and another company can't even see the report.
  expect((await bilal.call("approve_report", { runId })).result.content[0].text).toContain("403 Forbidden");
  expect((await chen.call("approve_report", { runId })).result.content[0].text).toContain("does not exist");
  expect((await amna.confirm("approve_report", { runId })).structuredContent.approved).toBe(true);
  await reportWhen(bilal, runId, "published");
});

it("runs an enterprise report as a task, on the company's own database", async () => {
  const { taskId } = await dina.get("generate_sales_report", { year: 2026 });
  const { report } = await waitFor(
    () => dina.get("get_task_status", { taskId }),
    (task) => task.report.status === "waiting_approval",
  );
  expect(report.summary).toMatchObject({ order_count: 1, revenue_cents: 7500 });
  await dina.confirm("cancel_task", { taskId });
  expect((await dina.get("get_task_status", { taskId })).status).toBe("cancelled");
});
