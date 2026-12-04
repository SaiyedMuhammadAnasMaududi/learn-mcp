import { redactSecrets } from "./security.js";

export interface SpanContext {
  traceId: string;
  spanId: string;
}

export async function withSpan<T>(
  name: string,
  attributes: Record<string, unknown>,
  fn: (span: SpanContext) => Promise<T>,
): Promise<T> {
  const traceId = crypto.randomUUID().replace(/-/g, "");
  const spanId = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const start = Date.now();

  try {
    const result = await fn({ traceId, spanId });
    console.log(
      JSON.stringify({
        ts: new Date().toISOString(),
        otel: true,
        traceId,
        spanId,
        name,
        durationMs: Date.now() - start,
        status: "OK",
        attributes: redactSecrets(attributes),
      }),
    );
    return result;
  } catch (err) {
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        otel: true,
        traceId,
        spanId,
        name,
        durationMs: Date.now() - start,
        status: "ERROR",
        error: err instanceof Error ? err.message : "unknown_error",
        attributes: redactSecrets(attributes),
      }),
    );
    throw err;
  }
}
