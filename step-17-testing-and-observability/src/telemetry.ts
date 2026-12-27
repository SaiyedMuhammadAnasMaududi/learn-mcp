import { tracing } from "cloudflare:workers";

// Every log line and custom span goes through here, so there is one place to
// check what leaves the server: IDs, counts, timings and kinds of failure.
// Never arguments, results, names, emails, SQL values, tokens or error messages
// (a message can quote any of those).

type Field = string | number | boolean | undefined;

/** One line of JSON. Cloudflare indexes each field, so it can be searched and counted. */
export function logEvent(
  level: "log" | "warn" | "error",
  event: string,
  fields: Record<string, Field | string[]> = {},
): void {
  console[level](JSON.stringify({ event, ...fields }));
}

/** The kind of error, such as "Error", "TypeError" or Postgres's "error 23505". */
export function errorType(error: unknown): string {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  const parts = [name, code].filter((part) => typeof part === "string" || typeof part === "number");
  return parts.join(" ").slice(0, 80) || "unknown";
}

/**
 * Time some work as a span in the request's trace. Spans started inside it nest
 * under it. An error is marked with its type only, then thrown on as before.
 */
export function withSpan<T>(
  name: string,
  attributes: Record<string, Field>,
  work: (addAttributes: (more: Record<string, Field>) => void) => Promise<T>,
): Promise<T> {
  return tracing.enterSpan(name, async (span) => {
    span.setAttributes(attributes);
    try {
      return await work((more) => void span.setAttributes(more));
    } catch (error) {
      span.setAttribute("error.type", errorType(error));
      throw error;
    }
  });
}

// Tools report problems as results, not exceptions. The code that knows why a
// call failed says so here; the result the user sees doesn't change.
const reasons = new WeakMap<object, string>();

export function withErrorType<T extends object>(result: T, type: string): T {
  reasons.set(result, type);
  return result;
}

/** Why a tool call failed, or undefined if it didn't. */
export function toolErrorType(result: unknown): string | undefined {
  const r = (result ?? {}) as { isError?: boolean; content?: Array<{ text?: string }> };
  if (!r.isError) return undefined;
  const text = r.content?.[0]?.text ?? "";
  if (text.startsWith("403 Forbidden")) return "forbidden";
  if (text.startsWith("Resource not found")) return "not_found";
  return reasons.get(r) ?? "rejected"; // a rule said no, such as an empty draft
}
