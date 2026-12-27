import { describe, expect, it } from "vitest";
import { amna, bilal, dina, useTestCompanies, waitFor } from "./world.js";

useTestCompanies();
const ids = (page: { orders: Array<{ id: string }> }) => page.orders.map((o) => o.id);

describe("reading orders", () => {
  it("lists the latest orders first, by date and not by ID", async () => {
    expect(ids(await amna.get("list_orders"))).toEqual(["ORD-2004", "ORD-5003", "ORD-1002", "ORD-9001"]);
  });

  it("pages through every order once", async () => {
    const first = await amna.get("list_orders", { limit: 3 });
    const second = await amna.get("list_orders", { limit: 3, cursor: first.nextCursor });
    expect([...ids(first), ...ids(second)]).toEqual(["ORD-2004", "ORD-5003", "ORD-1002", "ORD-9001"]);
    expect(second.nextCursor).toBeNull();
  });

  it("filters by date, including both ends", async () => {
    const page = await amna.get("list_orders", { startDate: "2026-02-10", endDate: "2026-03-05" });
    expect(ids(page)).toEqual(["ORD-5003", "ORD-1002"]);
    expect(ids(await amna.get("list_orders", { startDate: "2025-01-01", endDate: "2025-12-31" }))).toEqual([]);
  });

  it("adds up sales correctly, leaving out cancelled orders", async () => {
    // Worked out by hand: Jan 2 x 25.00, Feb 10 x 14.00, Mar 25.00 + 14.00.
    const { rows } = await amna.get("get_sales_summary", { groupBy: "month" });
    expect(rows.map((r: Record<string, unknown>) => [r.key, Number(r.revenue_cents)])).toEqual([
      ["2026-01", 5000],
      ["2026-02", 14000],
      ["2026-03", 3900],
    ]);
    const byProduct = await amna.get("get_sales_summary", { groupBy: "product" });
    expect(byProduct.rows.map((r: Record<string, unknown>) => [r.key, Number(r.revenue_cents)])).toEqual([
      ["prod-tea", 15400],
      ["prod-rice", 7500],
    ]);
  });

  it("reads an enterprise company's orders from its own database", async () => {
    expect(ids(await dina.get("list_orders"))).toEqual(["ORD-7001"]);
  });
});

describe("creating orders", () => {
  const eventFor = (person: typeof bilal, orderId: string) =>
    waitFor(
      () => person.get("list_recent_events"),
      ({ events }) => events.some((e: { payload: { orderId?: string } }) => e.payload.orderId === orderId),
    );

  it("saves a confirmed order at the catalog price and tells the user through an event", async () => {
    const order = { customerId: "cust-1", orderDate: "2026-05-01", items: [{ productId: "prod-rice", quantity: 3 }] };
    const { structuredContent: created } = await bilal.confirm("create_order", order);
    expect(created.totalCents).toBe(7500);
    const [latest] = (await bilal.get("list_orders", { limit: 1 })).orders;
    expect(latest).toMatchObject({ id: created.orderId, customer_name: "Amna's Customer", status: "pending" });
    expect(Number(latest.total_cents)).toBe(7500);
    await eventFor(bilal, created.orderId);
  });

  it("turns a draft into one order, even when it is submitted twice at once, and sends the event", async () => {
    await amna.get("add_to_draft", { customerId: "cust-1", productId: "prod-tea", quantity: 2 });
    const asked = await amna.get("submit_draft", { orderDate: "2026-05-02" });
    const again = await amna.get("submit_draft", { orderDate: "2026-05-02" });
    const submit = (a: typeof asked) =>
      amna.call("submit_draft", {
        orderDate: "2026-05-02",
        confirmationToken: a.confirmationToken,
        confirmationText: a.typeToConfirm,
      });
    const results = await Promise.all([submit(asked), submit(again)]);
    const saved = results.filter((r) => !r.result.isError);
    expect(saved).toHaveLength(1);
    const { orderId, totalCents } = saved[0].result.structuredContent;
    expect(totalCents).toBe(2800);
    expect((await amna.get("view_draft")).draft).toBeNull();
    const onThatDay = await amna.get("list_orders", { startDate: "2026-05-02", endDate: "2026-05-02" });
    expect(ids(onThatDay)).toEqual([orderId]);
    await eventFor(amna, orderId);
  });

  it("saves nothing for a product that doesn't exist", async () => {
    const items = [{ productId: "prod-rice", quantity: 1 }, { productId: "prod-none", quantity: 1 }];
    const { result } = await bilal.call("create_order", { customerId: "cust-1", orderDate: "2026-06-01", items });
    expect(result.isError).toBe(true);
    expect(ids(await bilal.get("list_orders", { startDate: "2026-06-01" }))).toEqual([]);
  });
});
