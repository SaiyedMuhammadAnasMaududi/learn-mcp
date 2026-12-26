import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import schemaSql from "../migrations/0001_better_auth.sql?raw";
import type { DbTransaction, TenantDbExecutor } from "../src/db.js";
import { parseOrderCsv, processImportBatch } from "../src/imports.js";

describe("learn-mcp-step-12 Queues bulk import & runtime authority", () => {
  const now = new Date().toISOString();

  beforeAll(async () => {
    const statements = schemaSql
      .split(";")
      .map((s: string) => s.trim())
      .filter(Boolean);
    for (const stmt of statements) {
      await env.AUTH_DB.prepare(stmt).run();
    }
    await env.AUTH_DB.batch([
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES ('org-q', 'Queue Co', 'queue-co', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u-q', 'Q User', 'q@co.pk', 1, ?1, ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES ('mq', 'org-q', 'u-q', 'admin', ?1)",
      ).bind(now),
    ]);
  });

  it("validates CSV headers and row types", () => {
    const bad = parseOrderCsv("wrong,header\n1,2");
    expect(bad.ok).toBe(false);

    const good = parseOrderCsv(
      "customer_id,order_date,product_id,quantity\ncust-kf,2026-12-03,prod-rice,5",
    );
    expect(good.ok).toBe(true);
    if (good.ok) {
      expect(good.rows[0]).toMatchObject({
        rowNumber: 1,
        customerId: "cust-kf",
        quantity: 5,
      });
    }
  });

  it("is idempotent on retried messages and stops if user was removed mid-run", async () => {
    const insertedRows = new Set<number>();
    let cancelled = false;

    const mockDb: TenantDbExecutor = {
      async runInTenantTransaction(_orgId, fn) {
        const tx: DbTransaction = {
          async query(sql, params = []) {
            if (sql.includes("SELECT row_number FROM import_rows")) {
              return insertedRows.has(Number(params[2])) ? [{ row_number: params[2] }] : [];
            }
            if (sql.includes("FROM customers")) return [{ id: "cust-kf" }];
            if (sql.includes("FROM products")) return [{ id: "prod-rice", catalog_price_cents: 2500 }];
            if (sql.includes("INSERT INTO import_rows")) {
              insertedRows.add(Number(params[2]));
            }
            if (sql.includes("SET status = 'cancelled'")) {
              cancelled = true;
            }
            return [];
          },
        };
        return fn(tx);
      },
    };

    const msg = {
      envelope: {
        orgId: "org-q",
        userId: "u-q",
        requestId: "req-1",
        tier: "shared" as const,
      },
      importId: "IMP-1",
      rows: [
        {
          rowNumber: 1,
          customerId: "cust-kf",
          orderDate: "2026-12-03",
          productId: "prod-rice",
          quantity: 2,
        },
      ],
    };

    const first = await processImportBatch(env, mockDb, msg);
    expect(first).toEqual({ stopped: false, processed: 1 });

    // Retry of same message does not duplicate
    const retry = await processImportBatch(env, mockDb, msg);
    expect(retry).toEqual({ stopped: false, processed: 0 });

    // Remove user mid-run: next batch stops and marks import cancelled
    await env.AUTH_DB.prepare(
      "DELETE FROM member WHERE organizationId = 'org-q' AND userId = 'u-q'",
    ).run();

    const afterRemoval = await processImportBatch(env, mockDb, {
      ...msg,
      rows: [{ ...msg.rows[0], rowNumber: 2 }],
    });
    expect(afterRemoval.stopped).toBe(true);
    expect(cancelled).toBe(true);
  });
});
