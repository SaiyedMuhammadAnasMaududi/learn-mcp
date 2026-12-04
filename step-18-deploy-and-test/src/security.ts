import {
  acceptedContent,
  inputRequired,
  type CallToolResult,
  type InputRequiredResult,
} from "@modelcontextprotocol/server";
import { z } from "zod";

export interface RequestStatePayload {
  orgId: string;
  userId: string;
  tool: string;
  argsHash: string;
  exp: number;
}

const SECRET_KEY_RE =
  /secret|token|password|api[_-]?key|authorization|connectionstring|database_url/i;

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function hashArgs(args: unknown): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(args)),
  );
  return toHex(digest).slice(0, 24);
}

export async function sealRequestState(
  payload: RequestStatePayload,
  secret: string,
): Promise<string> {
  const data = btoa(JSON.stringify(payload));
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(data),
  );
  return `${data}.${toHex(sig)}`;
}

export async function verifyRequestState(
  sealed: string,
  expected: { orgId: string; userId: string; tool: string; argsHash: string },
  secret: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const dot = sealed.indexOf(".");
  if (dot <= 0) {
    return { ok: false, reason: "Malformed requestState." };
  }
  const data = sealed.slice(0, dot);
  const sigHex = sealed.slice(dot + 1);
  const key = await importHmacKey(secret);
  // crypto.subtle.verify compares in constant time, so the check does not
  // leak how many leading characters of a forged signature were right.
  const sigBytes = hexToBytes(sigHex);
  const valid =
    sigBytes !== null &&
    (await crypto.subtle.verify(
      "HMAC",
      key,
      sigBytes,
      new TextEncoder().encode(data),
    ));
  if (!valid) {
    return { ok: false, reason: "Invalid requestState signature." };
  }

  let parsed: RequestStatePayload;
  try {
    parsed = JSON.parse(atob(data)) as RequestStatePayload;
  } catch {
    return { ok: false, reason: "Corrupted requestState payload." };
  }

  if (parsed.exp <= Date.now()) {
    return { ok: false, reason: "Confirmation expired; please retry." };
  }
  if (
    parsed.orgId !== expected.orgId ||
    parsed.userId !== expected.userId ||
    parsed.tool !== expected.tool ||
    parsed.argsHash !== expected.argsHash
  ) {
    return {
      ok: false,
      reason: "Confirmation does not match the caller, company, or arguments.",
    };
  }
  return { ok: true };
}

export function validateTokenAudience(
  tokenAudience: string | null | undefined,
  expectedResourceUrl: string,
): boolean {
  if (!tokenAudience) return true; // Legacy opaque token without explicit aud
  return tokenAudience === expectedResourceUrl;
}

export function wrapUntrustedData(label: string, text: string): string {
  const cleaned = text.replace(/<\/?untrusted_data[^>]*>/gi, "");
  return `<untrusted_data source="${label}">${cleaned}</untrusted_data>`;
}

export function redactSecrets<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item)) as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY_RE.test(k) ? "[REDACTED]" : redactSecrets(v);
    }
    return out as T;
  }
  return value;
}

export function auditLog(entry: {
  orgId: string;
  userId: string;
  tool: string;
  outcome: "ok" | "denied" | "error";
  detail?: Record<string, unknown>;
}): void {
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      audit: true,
      orgId: entry.orgId,
      userId: entry.userId,
      tool: entry.tool,
      outcome: entry.outcome,
      detail: entry.detail ? redactSecrets(entry.detail) : undefined,
    }),
  );
}

// ---------------------------------------------------------------------------
// Confirmations for destructive tools (stateless input_required pattern)
// ---------------------------------------------------------------------------

/** How long a confirmation stays valid. Short, so a stale one can't be replayed later. */
export const CONFIRMATION_TTL_MS = 5 * 60 * 1000;

const ConfirmSchema = z.object({ confirm: z.boolean() });

/**
 * The parts of the SDK's per-request context this helper reads. Typed
 * structurally so the SDK's own context object fits without a cast.
 */
export interface ConfirmationContext {
  mcpReq: {
    inputResponses?: Record<string, unknown>;
    requestState: <T = unknown>() => T | undefined;
    envelope?: unknown;
  };
}

export type ConfirmationOutcome =
  | { confirmed: true }
  | { confirmed: false; result: CallToolResult | InputRequiredResult };

/**
 * In the 2026-07-28 protocol the client declares its capabilities on every
 * request, inside the _meta envelope. Only ask through elicitation when the
 * client says it can show a form; otherwise use the two-call fallback.
 */
function clientSupportsElicitation(envelope: unknown): boolean {
  if (!envelope || typeof envelope !== "object") return false;
  for (const [key, value] of Object.entries(envelope)) {
    if (
      key.endsWith("clientCapabilities") &&
      value &&
      typeof value === "object" &&
      "elicitation" in value
    ) {
      return true;
    }
  }
  return false;
}

function refusal(text: string): ConfirmationOutcome {
  return {
    confirmed: false,
    result: { isError: true, content: [{ type: "text", text }] },
  };
}

/**
 * Gate a destructive tool behind an explicit user confirmation.
 *
 * - Clients with elicitation get `input_required` with a form, plus a
 *   requestState sealed by HMAC and bound to company, user, tool, arguments
 *   and an expiry. The retry must carry that state back and `confirm: true`.
 * - Clients without elicitation get a recoverable error holding the same
 *   sealed value as `confirmationToken`; the model shows the question to the
 *   user and, if they agree, calls again with the token (two-call fallback).
 *
 * Because the seal is bound to the caller, a token or state replayed by a
 * different user or company, or for different arguments, is refused.
 */
export async function confirmDestructive(opts: {
  ctx: ConfirmationContext;
  tenant: { orgId: string; userId: string };
  tool: string;
  args: Record<string, unknown>;
  message: string;
  secret: string | undefined;
}): Promise<ConfirmationOutcome> {
  const { ctx, tenant, tool, message, secret } = opts;
  if (!secret) {
    // Fail closed: without a signing secret we cannot prove who confirmed.
    return refusal(
      "This action needs a confirmation, but the server has no signing secret configured. Ask the administrator to set BETTER_AUTH_SECRET.",
    );
  }

  const { confirmationToken, ...rest } = opts.args;
  const expected = {
    orgId: tenant.orgId,
    userId: tenant.userId,
    tool,
    argsHash: await hashArgs(rest),
  };

  // Round 2 of the elicitation flow: the client echoed our requestState.
  const roundState = ctx.mcpReq.requestState<unknown>();
  if (typeof roundState === "string") {
    const check = await verifyRequestState(roundState, expected, secret);
    if (!check.ok) return refusal(`Confirmation refused: ${check.reason}`);
    const answer = acceptedContent(
      ctx.mcpReq.inputResponses,
      "confirm",
      ConfirmSchema,
    );
    if (answer?.confirm === true) return { confirmed: true };
    // Only an explicit "decline" (or an accepted form with confirm unticked)
    // means no. Some clients advertise elicitation but never show the form
    // and answer "cancel" for the user; then we fall back to asking in chat.
    const raw = ctx.mcpReq.inputResponses?.["confirm"] as { action?: string } | undefined;
    if (raw?.action === "decline" || raw?.action === "accept") {
      return refusal("Cancelled: the user did not confirm, so nothing was changed.");
    }
    return askInChat(expected, tool, message, secret);
  }

  // Round 2 of the two-call fallback: the model sent the token back.
  if (typeof confirmationToken === "string" && confirmationToken.length > 0) {
    const check = await verifyRequestState(confirmationToken, expected, secret);
    if (!check.ok) return refusal(`Confirmation refused: ${check.reason}`);
    return { confirmed: true };
  }

  // Round 1: nothing confirmed yet, so ask.
  const sealed = await sealRequestState(
    { ...expected, exp: Date.now() + CONFIRMATION_TTL_MS },
    secret,
  );
  if (clientSupportsElicitation(ctx.mcpReq.envelope)) {
    return {
      confirmed: false,
      result: inputRequired({
        inputRequests: {
          confirm: inputRequired.elicit({
            message,
            requestedSchema: ConfirmSchema,
          }),
        },
        requestState: sealed,
      }),
    };
  }
  return askInChat(expected, tool, message, secret);
}

/** Two-call fallback: a recoverable error carrying a sealed confirmationToken. */
async function askInChat(
  expected: Omit<RequestStatePayload, "exp">,
  tool: string,
  message: string,
  secret: string,
): Promise<ConfirmationOutcome> {
  const sealed = await sealRequestState(
    { ...expected, exp: Date.now() + CONFIRMATION_TTL_MS },
    secret,
  );
  return refusal(
    `Confirmation required, nothing has changed yet. ${message} ` +
      `Ask the user in the chat. Only if they agree, call ${tool} again with exactly the same arguments plus ` +
      `confirmationToken: "${sealed}". The token expires in 5 minutes and only works for this user, company and arguments.`,
  );
}

/** Optional input field every confirmed tool accepts, for the two-call fallback. */
export const confirmationTokenField = z
  .string()
  .max(2048)
  .optional()
  .describe(
    "Only send this when a previous call to this tool asked for confirmation and the user agreed. Copy the token exactly.",
  );
