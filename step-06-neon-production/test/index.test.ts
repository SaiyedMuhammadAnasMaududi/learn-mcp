import { describe, expect, it } from "vitest";
import { forTenant, type DbTransaction, type TenantDbExecutor } from "../src/db.js";
import { createOrder, listOrders } from "../src/sales.js";

describe("learn-mcp-step-06 Hyperdrive, transactions & RLS data matrix", () => {
  it("fails closed when orgId is empty", async () => {
    const unused: TenantDbExecutor = {
      async runInTenantTransaction() {
        throw new Error("should not execute");
      },
    };
    await expect(forTenant(unused, "", async () => "x")).rejects.toThrow(
      "Missing tenant orgId",
    );
  });

  it("paginates orders with cursor and isolates by org_id", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const mockExecutor: TenantDbExecutor = {
      async runInTenantTransaction(orgId, fn) {
        const tx: DbTransaction = {
          async query(sql, params = []) {
            queries.push({ sql, params });
            return [
              { id: "ORD-1003", org_id: orgId },
              { id: "ORD-1002", org_id: orgId },
              { id: "ORD-1001", org_id: orgId },
            ];
          },
        };
        return fn(tx);
      },
    };

    const page = await listOrders(mockExecutor, "org-alpha", { limit: 2 });
    expect(page.orders).toHaveLength(2);
    expect(page.nextCursor).toBe("ORD-1002");
    expect(queries[0]?.params[0]).toBe("org-alpha");
  });

  it("creates orders transactionally and returns identical not-found errors across tenants", async () => {
    const mockExecutor: TenantDbExecutor = {
      async runInTenantTransaction(_orgId, fn) {
        const tx: DbTransaction = {
          async query(sql) {
            if (sql.includes("FROM customers")) {
              return []; // Missing OR belongs to another tenant
            }
            return [];
          },
        };
        return fn(tx);
      },
    };

    const res = await createOrder(mockExecutor, "org-beta", {
      customerId: "cust-kf",
      orderDate: "2026-12-03",
      items: [{ productId: "prod-rice", quantity: 2 }],
    });
    expect(res).toEqual({
      ok: false,
      error: 'Resource not found: customer "cust-kf" does not exist.',
    });
  });
});
