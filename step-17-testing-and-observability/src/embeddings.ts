import { withSpan } from "./telemetry.js";

export const EMBEDDING_DIMENSIONS = 1024;

export interface Embedder {
  embed(texts: string[]): Promise<number[][]>;
}

/**
 * Production embedder backed by Cloudflare Workers AI (@cf/baai/bge-m3, 1,024 dims).
 */
export function createWorkersAiEmbedder(ai: Ai): Embedder {
  return {
    async embed(texts: string[]): Promise<number[][]> {
      if (texts.length === 0) {
        return [];
      }
      const res = (await withSpan("ai.embed", { "ai.texts": texts.length }, () =>
        ai.run("@cf/baai/bge-m3", { text: texts }),
      )) as { data?: number[][] };
      const vectors = res.data ?? [];
      for (const v of vectors) {
        if (v.length !== EMBEDDING_DIMENSIONS) {
          throw new Error(
            `Expected ${EMBEDDING_DIMENSIONS}-dim embedding, got ${v.length}.`,
          );
        }
      }
      return vectors;
    },
  };
}

/**
 * Deterministic 1,024-dim embedder for unit tests and offline CI evals.
 */
export function createDeterministicTestEmbedder(): Embedder {
  return {
    async embed(texts: string[]): Promise<number[][]> {
      return texts.map((text) => deterministicVector(text));
    },
  };
}

export function deterministicVector(text: string): number[] {
  const vec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s%]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

  for (const token of tokens) {
    let h = 2166136261;
    for (let i = 0; i < token.length; i++) {
      h ^= token.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = Math.abs(h) % EMBEDDING_DIMENSIONS;
    vec[idx] += 1;
  }

  const norm = Math.sqrt(vec.reduce((acc, x) => acc + x * x, 0)) || 1;
  return vec.map((x) => x / norm);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export function toPgVectorLiteral(vec: number[]): string {
  return `[${vec.join(",")}]`;
}
