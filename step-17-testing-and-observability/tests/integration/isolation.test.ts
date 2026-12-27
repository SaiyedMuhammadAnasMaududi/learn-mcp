import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { forTenant, resolveTenantDb } from "../../src/db.js";
import { amna, bilal, chen, COMPANY_A, COMPANY_B, dina, ENTERPRISE, sql, useTestCompanies, waitFor } from "./world.js";

useTestCompanies();

describe("two users in the same company", () => {
  it("share the company's orders", async () => {
    expect(await bilal.get("list_orders")).toEqual(await amna.get("list_orders"));
  });

  it("can't see or clear each other's drafts", async () => {
    await amna.get("add_to_draft", { customerId: "cust-1", productId: "prod-tea", quantity: 7 });
    expect((await bilal.get("view_draft")).draft).toBeNull();
    await bilal.get("add_to_draft", { productId: "prod-rice", quantity: 1 });
    await bilal.confirm("clear_draft");
    expect((await amna.get("view_draft")).draft.items).toEqual([{ productId: "prod-tea", quantity: 7 }]);
  });

  it("get only their own events", async () => {
    const order = { customerId: "cust-1", orderDate: "2026-05-05", items: [{ productId: "prod-rice", quantity: 1 }] };
    await amna.confirm("create_order", order);
    await waitFor(() => amna.get("list_recent_events"), ({ events }) => events.length > 0);
    expect((await bilal.get("list_recent_events")).events).toEqual([]);
  });

  it("can't cancel each other's reports unless they are an admin", async () => {
    const { runId } = await amna.get("start_sales_report", { year: 2026 });
    const { result } = await bilal.call("cancel_task", { taskId: runId });
    expect(result.content[0].text).toContain("403 Forbidden");
  });
});

describe("two companies using the same IDs", () => {
  it("each see only their own orders, customers and totals", async () => {
    const [a, b, e] = await Promise.all([amna, chen, dina].map((p) => p.call("list_orders")));
    expect(JSON.stringify(a)).not.toMatch(/Secret|Enterprise/);
    expect(JSON.stringify(b)).not.toMatch(/Amna|Enterprise/);
    expect(JSON.stringify(e)).not.toMatch(/Amna|Secret/);
    const { rows } = await chen.get("get_sales_summary", { groupBy: "customer" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ label: "Chen's Secret Customer" });
    expect(Number(rows[0].revenue_cents)).toBe(9999);
  });

  it("order at their own price, and only in their own books", async () => {
    const order = { customerId: "cust-1", orderDate: "2026-09-09", items: [{ productId: "prod-rice", quantity: 1 }] };
    const { structuredContent } = await chen.confirm("create_order", order);
    expect(structuredContent.totalCents).toBe(9999);
    expect((await amna.get("list_orders", { startDate: "2026-09-09" })).orders).toEqual([]);
  });
});

describe("the database itself keeps companies apart, even if our SQL forgets to", () => {
  const owners = (rows: Record<string, unknown>[]) => rows.map((r) => r.org_id);

  it("hides other companies' rows from a query with no company filter", async () => {
    for (const table of ["orders", "order_items", "customers", "products", "categories", "audit_log"]) {
      const seen = owners(await sql(COMPANY_A, `SELECT DISTINCT org_id FROM ${table}`));
      expect(seen, table).toEqual([COMPANY_A]);
    }
  });

  it("shows nothing when no company is set", async () => {
    const rows = await forTenant(resolveTenantDb(env, { tier: "shared" }), COMPANY_A, async (tx) => {
      await tx.query("SELECT set_config('app.tenant_id', '', true)");
      return tx.query("SELECT org_id FROM orders");
    });
    expect(rows).toEqual([]);
  });

  it("refuses to write, change or delete another company's rows", async () => {
    await expect(
      sql(COMPANY_A, "INSERT INTO categories (org_id, id, name) VALUES ($1, 'cat-x', 'X')", [COMPANY_B]),
    ).rejects.toThrow(/row-level security/);
    expect(await sql(COMPANY_A, "UPDATE products SET name = 'x' WHERE org_id = $1 RETURNING id", [COMPANY_B])).toEqual([]);
    expect(await sql(COMPANY_A, "DELETE FROM order_items WHERE org_id = $1 RETURNING order_id", [COMPANY_B])).toEqual([]);
  });

  it("keeps the enterprise company out of the shared database", async () => {
    const rows = await forTenant(resolveTenantDb(env, { tier: "shared" }), ENTERPRISE, (tx) => tx.query("SELECT id FROM orders"));
    expect(rows).toEqual([]);
  });
});
