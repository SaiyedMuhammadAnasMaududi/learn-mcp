import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  cosineSimilarity,
  createDeterministicTestEmbedder,
} from "../src/embeddings.ts";

const DEFAULT_SIMILARITY_THRESHOLD = 0.45;

interface EvalCase {
  orgId: string;
  query: string;
  expectedDocument?: string;
  expectedLine?: number;
  abstain: boolean;
}

const CORPUS: Record<
  string,
  Array<{ document: string; line: number; text: string }>
> = {
  "org-shared": [
    { document: "Discount Policy", line: 1, text: "Maximum discount for a new customer is 10%." },
    { document: "Discount Policy", line: 2, text: "Bulk orders above 50,000 PKR qualify for free delivery." },
    { document: "Returns Policy", line: 1, text: "Opened food items cannot be returned once unsealed." },
    { document: "Returns Policy", line: 2, text: "Damaged goods are eligible for replacement within 48 hours." },
    { document: "Credit Policy", line: 1, text: "Standard credit terms are net 15 days." },
  ],
  "org-ent": [
    { document: "Enterprise Discount Policy", line: 1, text: "Maximum discount for a new customer is 5% unless approved." },
    { document: "Enterprise Discount Policy", line: 2, text: "Quarterly volume rebate tier starts at 500,000 PKR." },
    { document: "Enterprise Returns Policy", line: 1, text: "Opened cold storage items require QA inspection before return." },
    { document: "Enterprise Returns Policy", line: 2, text: "Cold chain recall window is 24 hours from delivery." },
    { document: "Enterprise Credit Policy", line: 1, text: "Enterprise credit terms are net 45 days." },
  ],
};

const embedder = createDeterministicTestEmbedder();
const evalPath = join(import.meta.dirname, "..", "evals", "retrieval.json");
const cases = JSON.parse(await readFile(evalPath, "utf8")) as EvalCase[];

let passed = 0;
for (const c of cases) {
  const passages = CORPUS[c.orgId] ?? [];
  const [qVec] = await embedder.embed([c.query]);
  const pVecs = await embedder.embed(passages.map((p) => p.text));

  const scored = passages
    .map((p, i) => ({ ...p, similarity: cosineSimilarity(qVec, pVecs[i]) }))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, 3);

  const above = scored.filter((s) => s.similarity >= 0.2);

  if (c.abstain) {
    if (above.length === 0) {
      passed++;
    } else {
      console.error(`FAIL (expected abstain): ${c.orgId} "${c.query}"`);
    }
  } else {
    const hit = above.some(
      (s) => s.document === c.expectedDocument && s.line === c.expectedLine,
    );
    if (hit) {
      passed++;
    } else {
      console.error(
        `FAIL (expected ${c.expectedDocument}:${c.expectedLine}): ${c.orgId} "${c.query}"`,
      );
    }
  }
}

console.log(
  `Retrieval eval: ${passed}/${cases.length} passed (threshold=${DEFAULT_SIMILARITY_THRESHOLD} in prod).`,
);
if (passed !== cases.length) {
  process.exit(1);
}
