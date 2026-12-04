import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  BUSINESS_QUESTIONS,
  compareDesigns,
  QUESTION_SQL,
  runBusinessQuestion,
  type QueryRunner,
} from "../src/sales.js";

describe("learn-mcp-step-05 relational schema & fixed SQL tools", () => {
  it("rejects unauthenticated /mcp requests with 401", async () => {
    const res = await SELF.fetch("https://example.com/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
  });

  it("parameterizes all 10 business questions with org_id", async () => {
    expect(BUSINESS_QUESTIONS).toHaveLength(10);

    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const mockRunner: QueryRunner = async (sql, params) => {
      calls.push({ sql, params });
      return [{ sample: 1 }];
    };

    for (const q of BUSINESS_QUESTIONS) {
      expect(QUESTION_SQL[q].sql).toContain("$1");
      const res = await runBusinessQuestion(mockRunner, "org-demo", q);
      expect(res.rows).toHaveLength(1);
    }

    expect(calls).toHaveLength(10);
    for (const call of calls) {
      expect(call.params).toEqual(["org-demo"]);
    }
  });

  it("compares flat vs. 3NF designs for all three anomaly aspects", async () => {
    const mockRunner: QueryRunner = async (_sql, params) => {
      expect(params).toEqual(["org-demo"]);
      return [{ row: "ok" }];
    };

    const cities = await compareDesigns(mockRunner, "org-demo", "customer_cities");
    expect(cities.anomalyExplanation).toContain("Update anomaly");

    const multi = await compareDesigns(mockRunner, "org-demo", "multi_product_rows");
    expect(multi.anomalyExplanation).toContain("1NF violation");

    const price = await compareDesigns(mockRunner, "org-demo", "historical_price");
    expect(price.anomalyExplanation).toContain("3NF exception");
  });
});
