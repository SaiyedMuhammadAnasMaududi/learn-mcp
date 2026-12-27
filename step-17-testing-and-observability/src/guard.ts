import type { McpServer, StandardSchemaV1 } from "@modelcontextprotocol/server";
import { recordAudit, type AuditEntry } from "./audit.js";
import type { TenantDbExecutor } from "./db.js";
import { TOOL_SCOPES } from "./scopes.js";
import { logEvent, toolErrorType, withSpan } from "./telemetry.js";
import { tenantObjectName, type TenantContext } from "./tenant.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** Calls allowed per user. A confirmed action takes two calls. */
export const USER_LIMITS = {
  read: { limit: 120, windowMs: MINUTE },
  write: { limit: 30, windowMs: MINUTE },
  costly: { limit: 20, windowMs: MINUTE },
};
/** Shared by a whole company, so one company can't use up the free-plan allowance. */
export const COMPANY_COSTLY_LIMIT = { limit: 500, windowMs: DAY };

/** Tools that spend Workers AI, queue or Workflow allowance. */
const COSTLY_TOOLS = new Set([
  "search_sales_policy",
  "find_products",
  "add_policy_document",
  "bulk_import_orders",
  "start_sales_report",
  "generate_sales_report",
]);

/** Arguments worth auditing. Their formats allow only IDs, never free text. */
const TARGET_ARGUMENTS = ["userId", "runId", "taskId", "importId", "customerId"];

/** Where a call came from, and how to finish work after the response is sent. */
export interface Caller {
  clientId: string;
  waitUntil: (work: Promise<unknown>) => void;
}

function kindOf(tool: string): keyof typeof USER_LIMITS {
  if (COSTLY_TOOLS.has(tool)) return "costly";
  return (TOOL_SCOPES[tool]?.length ?? 2) > 1 ? "write" : "read";
}

/** Returns 0 when the call may go ahead, or the seconds to wait. */
async function secondsToWait(env: Env, tenant: TenantContext, tool: string): Promise<number> {
  const object = (name: string) => env.USER_STATE.get(env.USER_STATE.idFromName(name));
  const kind = kindOf(tool);
  const { limit, windowMs } = USER_LIMITS[kind];
  const user = await object(tenantObjectName(tenant.orgId, tenant.userId)).consumeRate(kind, limit, windowMs);
  if (!user.allowed || kind !== "costly") return user.retryAfterSec;
  const company = await object(tenantObjectName(tenant.orgId)).consumeRate(
    "costly",
    COMPANY_COSTLY_LIMIT.limit,
    COMPANY_COSTLY_LIMIT.windowMs,
  );
  return company.retryAfterSec;
}

/**
 * One line for every tool call, whether or not it ran. The error type says why
 * it failed; `fields` names the wrong arguments but never repeats their values.
 */
export function logToolCall(
  tenant: TenantContext,
  clientId: string,
  call: {
    tool: string;
    result: AuditEntry["result"];
    errorType?: string;
    target?: string;
    durationMs?: number;
    fields?: string[];
  },
): void {
  logEvent(call.errorType === "internal" ? "error" : "log", "tool_call", {
    requestId: tenant.requestId,
    orgId: tenant.orgId,
    userId: tenant.userId,
    clientId,
    ...call,
  });
}

/**
 * The SDK checks arguments before our code runs, so a wrong call would leave no
 * trace. Those matter: they show where the model misreads a tool's schema.
 */
function reportInvalidInput<T extends StandardSchemaV1>(schema: T, report: (fields: string[]) => void): T {
  const standard = schema["~standard"];
  const validate: typeof standard.validate = async (value) => {
    const checked = await standard.validate(value);
    if (checked.issues) {
      // The first path segment is one of our own argument names, or empty for an unknown one.
      report([...new Set(checked.issues.map(({ path }) => String(path?.[0] ?? "(unknown argument)")))]);
    }
    return checked;
  };
  return Object.create(schema, { "~standard": { value: { ...standard, validate } } }) as T;
}

function outcome(result: unknown): AuditEntry["result"] {
  const r = (result ?? {}) as {
    isError?: boolean;
    resultType?: string;
    structuredContent?: { status?: string };
  };
  if (r.isError) return toolErrorType(result) === "forbidden" ? "denied" : "error";
  const asked =
    r.resultType === "input_required" || r.structuredContent?.status === "confirmation_required";
  return asked ? "asked" : "ok";
}

/**
 * Limit and audit every tool registered after this call. Install it before the
 * other wrappers, so it sees each call first and each final result last.
 */
export function guardTools(
  server: McpServer,
  env: Env,
  tenant: TenantContext,
  db: TenantDbExecutor,
  caller: Caller,
): void {
  // registerTool has several generic overloads; we wrap the input schema and the callback (last argument).
  const target = server as unknown as { registerTool: (...args: unknown[]) => unknown };
  const original = target.registerTool.bind(server);
  target.registerTool = (...args: unknown[]) => {
    const tool = String(args[0]);
    const config = args[1] as { inputSchema?: StandardSchemaV1 };
    if (config.inputSchema) {
      const inputSchema = reportInvalidInput(config.inputSchema, (fields) =>
        logToolCall(tenant, caller.clientId, { tool, result: "error", errorType: "invalid_arguments", fields }),
      );
      args[1] = { ...config, inputSchema };
    }
    const handler = args[args.length - 1] as (...a: unknown[]) => Promise<unknown>;
    args[args.length - 1] = async (...callArgs: unknown[]) => {
      const started = Date.now();
      const wait = await secondsToWait(env, tenant, tool);
      if (wait > 0) {
        // Log line only: a flood of refused calls must not become a flood of database writes.
        logToolCall(tenant, caller.clientId, { tool, result: "denied", errorType: "rate_limited" });
        return {
          isError: true,
          content: [{ type: "text", text: `Too many requests. Try again in ${wait} second(s).` }],
        };
      }
      const result = await withSpan(`tool ${tool}`, { "org.id": tenant.orgId, "user.id": tenant.userId }, async (add) => {
        const value = await handler(...callArgs);
        add({ "tool.result": outcome(value), "error.type": toolErrorType(value) });
        return value;
      });
      const input = (callArgs[0] ?? {}) as Record<string, unknown>;
      const target = TARGET_ARGUMENTS.map((name) => input[name]).find((v) => typeof v === "string") as string | undefined;
      const call = { tool, target, result: outcome(result), durationMs: Date.now() - started };
      logToolCall(tenant, caller.clientId, { ...call, errorType: toolErrorType(result) });
      caller.waitUntil(
        recordAudit(db, {
          orgId: tenant.orgId,
          actor: tenant.userId,
          clientId: caller.clientId,
          ...call,
        }),
      );
      return result;
    };
    return original(...args);
  };
}
