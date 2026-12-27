// Workers AI doesn't run in tests, so these use a simple word-matching embedder.
// They prove the SQL, the citations and the separation, not the model's judgement.
import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { resolveTenantDb } from "../../src/db.js";
import { createDeterministicTestEmbedder } from "../../src/embeddings.js";
import { addPolicyDocument, findPolicyDocument, findProducts, searchSalesPolicy } from "../../src/retrieval.js";
import { COMPANY_A, COMPANY_B, sql, useTestCompanies } from "./world.js";

useTestCompanies();
const embedder = createDeterministicTestEmbedder();
const db = () => resolveTenantDb(env, { tier: "shared" });

it("cites the exact line, abstains when nothing fits, and stays inside the company", async () => {
  await addPolicyDocument(db(), embedder, COMPANY_A, "Returns", "Our rules\n\nreturns accepted within 14 days");
  const found = await searchSalesPolicy(db(), embedder, COMPANY_A, "returns accepted within how many days");
  expect(found.passages[0]).toMatchObject({ documentTitle: "Returns", lineNumber: 3 });
  expect((await searchSalesPolicy(db(), embedder, COMPANY_A, "parking permits")).abstained).toBe(true);
  expect((await searchSalesPolicy(db(), embedder, COMPANY_B, "returns accepted within 14 days")).abstained).toBe(true);
});

it("replaces a document instead of keeping both versions", async () => {
  await addPolicyDocument(db(), embedder, COMPANY_A, "Credit terms", "credit is 15 days\nlimit is 500");
  await addPolicyDocument(db(), embedder, COMPANY_A, "credit TERMS", "credit is 30 days");
  expect(await findPolicyDocument(db(), COMPANY_A, "Credit terms")).toEqual({ title: "credit TERMS", passageCount: 1 });
});

it("finds a product by its description, even one that was never indexed", async () => {
  const [best] = await findProducts(db(), embedder, COMPANY_A, "loose leaf tea");
  expect(best).toMatchObject({ id: "prod-tea", name: "Green Tea" });
  // Company A's search must not touch company B's products.
  const [{ indexed }] = await sql(COMPANY_B, "SELECT COUNT(embedding)::int AS indexed FROM products");
  expect(indexed).toBe(0);
});
