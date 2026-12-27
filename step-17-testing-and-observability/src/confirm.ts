import {
  acceptedContent,
  CLIENT_CAPABILITIES_META_KEY,
  createRequestStateCodec,
  inputRequired,
  inputResponse,
  type ClientCapabilities,
  type InputRequiredResult,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireSecret } from "./secrets.js";
import { withErrorType } from "./telemetry.js";
import { tenantObjectName, type TenantContext } from "./tenant.js";

/** Long enough to read and type, short enough that an old confirmation is useless. */
export const CONFIRMATION_SECONDS = 5 * 60;

/** Add these to a confirmed tool's input, for clients that can't show a form. */
export const confirmationInput = {
  confirmationToken: z
    .string()
    .max(2000)
    .optional()
    .describe("Only for the second call: the confirmationToken returned by the first call."),
  confirmationText: z
    .string()
    .max(100)
    .optional()
    .describe("Only for the second call: exactly what the user typed. Ask the user; never fill it in yourself."),
};

interface ConfirmationState {
  /** Used once, then refused. */
  id: string;
  /** A state made for a form can't be sent back as a fallback token, or the reverse. */
  via: "form" | "token";
}

export interface ConfirmationRequest {
  tool: string;
  /** Every argument that changes what the tool does, without the confirmation fields. */
  args: Record<string, unknown>;
  /** Exactly what will happen, in one or two sentences. */
  summary: string;
  /** What the user must type: the item's own number, or a word naming the action. */
  typeToConfirm: string;
  confirmationToken?: string;
  confirmationText?: string;
}

type ConfirmationOutcome =
  | { confirmed: true }
  | { confirmed: false; result: InputRequiredResult | TextResult };

interface TextResult {
  [key: string]: unknown;
  isError?: boolean;
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
}

/** Same values give the same text, whatever order the keys arrived in. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1)))
      : inner,
  );
}

/**
 * What a confirmation is tied to. The codec stores an HMAC of this text and
 * refuses the state if any part differs on the way back. The company and user
 * come from the verified token and database, never from tool input.
 */
export function confirmationBinding(
  tenant: Pick<TenantContext, "orgId" | "userId">,
  tool: string,
  args: Record<string, unknown>,
): string {
  return canonical([tenant.orgId, tenant.userId, tool, args]);
}

/** Text from the database, made safe to quote in a one-line message. */
export function quote(text: string, max = 80): string {
  const line = text.replace(/[\p{C}\s]+/gu, " ").trim();
  return `"${line.length > max ? `${line.slice(0, max)}…` : line}"`;
}

function canShowForm(ctx: ServerContext): boolean {
  // The SDK types this envelope as {}, although it carries the client's capabilities.
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const capabilities = envelope?.[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined;
  const elicitation = capabilities?.elicitation;
  // An empty object means form mode; a client may also support only URLs.
  return Boolean(elicitation && (elicitation.form || !elicitation.url));
}

const refuse = (reason: string): ConfirmationOutcome => ({
  confirmed: false,
  result: withErrorType<TextResult>(
    { isError: true, content: [{ type: "text", text: `Nothing was changed. ${reason}` }] },
    "not_confirmed",
  ),
});

const INVALID =
  "This confirmation is missing, invalid, expired or already used. Call the tool again without any confirmation to start over.";

/**
 * Ask the user to confirm, or check the confirmation they sent back.
 * Do the action only when this returns { confirmed: true }.
 */
export async function confirmAction(
  ctx: ServerContext,
  env: Env,
  tenant: TenantContext,
  request: ConfirmationRequest,
): Promise<ConfirmationOutcome> {
  const { tool, args, summary, typeToConfirm } = request;
  // One codec per call, because the SDK's context doesn't carry the tool's arguments.
  const codec = createRequestStateCodec<ConfirmationState>({
    key: requireSecret(env, "CONFIRMATION_KEY"),
    ttlSeconds: CONFIRMATION_SECONDS,
    bind: () => confirmationBinding(tenant, tool, args),
  });
  const mint = (via: ConfirmationState["via"]) =>
    codec.mint({ id: crypto.randomUUID(), via }, ctx);

  const useForm = canShowForm(ctx);
  let state: string | undefined;
  let typed: string | undefined;

  if (useForm) {
    // A client that can show the form must use it, so the fallback isn't a way around it.
    if (request.confirmationToken || request.confirmationText) return refuse(INVALID);
    state = ctx.mcpReq.requestState<string>();
    const answer = inputResponse(ctx.mcpReq.inputResponses, "confirm");
    if (state === undefined && answer.kind === "missing") {
      return {
        confirmed: false,
        result: inputRequired({
          requestState: await mint("form"),
          inputRequests: {
            confirm: inputRequired.elicit({
              message: `${summary} Type ${typeToConfirm} to confirm.`,
              requestedSchema: z.object({
                confirm: z.string().max(100).describe(`Type ${typeToConfirm} to confirm`),
              }),
            }),
          },
        }),
      };
    }
    if (answer.kind === "elicit" && answer.action !== "accept") {
      return refuse("The user did not confirm. Don't try again unless they ask.");
    }
    typed = acceptedContent(
      ctx.mcpReq.inputResponses,
      "confirm",
      z.object({ confirm: z.string() }),
    )?.confirm;
  } else {
    state = request.confirmationToken;
    typed = request.confirmationText;
    if (state === undefined && typed === undefined) {
      return {
        confirmed: false,
        result: {
          content: [
            {
              type: "text",
              text: `Nothing has changed yet. ${summary} Show this to the user and ask them to type ${typeToConfirm}. Then call ${tool} again with the same arguments, plus confirmationToken and what they typed as confirmationText.`,
            },
          ],
          structuredContent: {
            status: "confirmation_required",
            summary,
            typeToConfirm,
            confirmationToken: await mint("token"),
            expiresInSeconds: CONFIRMATION_SECONDS,
          },
        },
      };
    }
  }

  if (!state) return refuse(INVALID);
  let verified: ConfirmationState;
  try {
    verified = await codec.verify(state, ctx);
  } catch {
    return refuse(INVALID); // changed, expired, or for another user, company, tool or arguments
  }
  if (verified.via !== (useForm ? "form" : "token")) return refuse(INVALID);
  if (typed?.trim() !== typeToConfirm) {
    return refuse(`The text typed did not match ${typeToConfirm}.`);
  }

  // The codec can't tell a second use from the first, so remember each one until it expires.
  const stub = env.USER_STATE.get(
    env.USER_STATE.idFromName(tenantObjectName(tenant.orgId, tenant.userId)),
  );
  if (!(await stub.useConfirmation(verified.id, CONFIRMATION_SECONDS))) return refuse(INVALID);
  return { confirmed: true };
}
