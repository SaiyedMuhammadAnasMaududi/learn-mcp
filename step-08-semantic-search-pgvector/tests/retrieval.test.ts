import { describe, expect, it } from "vitest";
import type { DbTransaction, TenantDbExecutor } from "../src/db.js";
import {
  createDeterministicTestEmbedder,
  EMBEDDING_DIMENSIONS,
} from "../src/embeddings.js";
import { searchSalesPolicy } from "../src/retrieval.js";

describe("learn-mcp-step-08 pgvector semantic search", () => {
  it("produces 1,024-dimension normalized vectors deterministically", async () => {
    const embedder = createDeterministicTestEmbedder();
    const [v1, v2] = await embedder.embed([
      "maximum discount 10%",
      "maximum discount 10%",
    ]);
    expect(v1).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(v1).toEqual(v2);
  });

  it("cites document and line when above threshold and abstains below threshold", async () => {
    const embedder = createDeterministicTestEmbedder();
    const mockDb: TenantDbExecutor = {
      async runInTenantTransaction(_orgId, fn) {
        const tx: DbTransaction = {
          async query() {
            return [
              {
                document_title: "Discount Policy",
                line_number: 1,
                passage_text: "Maximum discount for a new customer is 10%.",
                similarity: 0.82,
              },
            ];
          },
        };
        return fn(tx);
      },
    };

    const cited = await searchSalesPolicy(
      mockDb,
      embedder,
      "org-shared",
      "discount",
    );
    expect(cited.abstained).toBe(false);
    expect(cited.passages[0]).toMatchObject({
      documentTitle: "Discount Policy",
      lineNumber: 1,
    });

    const abstained = await searchSalesPolicy(
      mockDb,
      embedder,
      "org-shared",
      "discount",
      0.95,
    );
    expect(abstained.abstained).toBe(true);
    expect(abstained.passages).toHaveLength(0);
  });
});
