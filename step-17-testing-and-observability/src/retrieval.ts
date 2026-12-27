import { forTenant, type TenantDbExecutor } from "./db.js";
import { toPgVectorLiteral, type Embedder } from "./embeddings.js";

export const DEFAULT_SIMILARITY_THRESHOLD = 0.45;
const MAX_POLICY_LINES = 500;
const EMBED_BATCH = 50;

export interface CitedPassage {
  documentTitle: string;
  lineNumber: number;
  text: string;
  similarity: number;
}

export async function searchSalesPolicy(
  db: TenantDbExecutor,
  embedder: Embedder,
  orgId: string,
  query: string,
  threshold = DEFAULT_SIMILARITY_THRESHOLD,
): Promise<{
  abstained: boolean;
  message: string;
  passages: CitedPassage[];
}> {
  const [queryVec] = await embedder.embed([query]);
  const literal = toPgVectorLiteral(queryVec);

  const rows = await forTenant(db, orgId, async (tx) =>
    tx.query(
      `SELECT document_title, line_number, passage_text,
              (1 - (embedding <=> $1::vector)) AS similarity
       FROM policy_passages
       WHERE org_id = $2
       ORDER BY embedding <=> $1::vector ASC
       LIMIT 3`,
      [literal, orgId],
    ),
  );

  const passages: CitedPassage[] = rows
    .map((r) => ({
      documentTitle: String(r.document_title),
      lineNumber: Number(r.line_number),
      text: String(r.passage_text),
      similarity: Number(Number(r.similarity).toFixed(4)),
    }))
    .filter((p) => p.similarity >= threshold);

  if (passages.length === 0) {
    return {
      abstained: true,
      message:
        "No policy passage met the similarity threshold. Tell the user the company's policies do not cover this question.",
      passages: [],
    };
  }

  return {
    abstained: false,
    message: `Found ${passages.length} cited policy passage(s).`,
    passages,
  };
}

export async function findProducts(
  db: TenantDbExecutor,
  embedder: Embedder,
  orgId: string,
  query: string,
): Promise<Array<{ id: string; sku: string; name: string; description: string; similarity: number }>> {
  const [queryVec] = await embedder.embed([query]);
  const literal = toPgVectorLiteral(queryVec);

  const rows = await forTenant(db, orgId, async (tx) =>
    tx.query(
      `SELECT id, sku, name, COALESCE(description, '') AS description,
              (1 - (embedding <=> $1::vector)) AS similarity
       FROM products
       WHERE org_id = $2 AND embedding IS NOT NULL
       ORDER BY embedding <=> $1::vector ASC
       LIMIT 5`,
      [literal, orgId],
    ),
  );

  return rows.map((r) => ({
    id: String(r.id),
    sku: String(r.sku),
    name: String(r.name),
    description: String(r.description),
    similarity: Number(Number(r.similarity).toFixed(4)),
  }));
}

/** Titles that differ only in case or punctuation are the same document. */
function policyDocumentId(title: string): string {
  return `doc-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
}

/** The document that adding this title would replace, if there is one. */
export async function findPolicyDocument(
  db: TenantDbExecutor,
  orgId: string,
  title: string,
): Promise<{ title: string; passageCount: number } | null> {
  const [row] = await forTenant(db, orgId, async (tx) =>
    tx.query(
      `SELECT d.title, COUNT(p.id)::int AS passage_count
       FROM policy_documents d
       LEFT JOIN policy_passages p ON p.org_id = d.org_id AND p.document_id = d.id
       WHERE d.org_id = $1 AND d.id = $2
       GROUP BY d.title`,
      [orgId, policyDocumentId(title)],
    ),
  );
  return row ? { title: String(row.title), passageCount: Number(row.passage_count) } : null;
}

export async function addPolicyDocument(
  db: TenantDbExecutor,
  embedder: Embedder,
  orgId: string,
  title: string,
  content: string,
): Promise<{ ok: true; documentId: string; passageCount: number } | { ok: false; error: string }> {
  const lines = content
    .split(/\r?\n/)
    .map((line, index) => ({ text: line.trim(), lineNumber: index + 1 }))
    .filter((entry) => entry.text.length > 0);

  if (lines.length === 0) {
    return { ok: false, error: "The document must contain at least one non-empty line." };
  }

  if (lines.length > MAX_POLICY_LINES) {
    return { ok: false, error: `A policy document can have up to ${MAX_POLICY_LINES} non-empty lines.` };
  }

  const vectors: number[][] = [];
  for (let i = 0; i < lines.length; i += EMBED_BATCH) {
    vectors.push(...(await embedder.embed(lines.slice(i, i + EMBED_BATCH).map((l) => l.text))));
  }
  const documentId = policyDocumentId(title);

  await forTenant(db, orgId, async (tx) => {
    await tx.query(
      `INSERT INTO policy_documents (org_id, id, title, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (org_id, id) DO UPDATE SET title = EXCLUDED.title, updated_at = NOW()`,
      [orgId, documentId, title],
    );

    await tx.query(
      "DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2",
      [orgId, documentId],
    );

    for (let i = 0; i < lines.length; i++) {
      const passageId = `${documentId}-L${lines[i].lineNumber}`;
      await tx.query(
        `INSERT INTO policy_passages
         (org_id, id, document_id, document_title, line_number, passage_text, embedding)
         VALUES ($1, $2, $3, $4, $5, $6, $7::vector)`,
        [
          orgId,
          passageId,
          documentId,
          title,
          lines[i].lineNumber,
          lines[i].text,
          toPgVectorLiteral(vectors[i]),
        ],
      );
    }
  });

  return { ok: true, documentId, passageCount: lines.length };
}
