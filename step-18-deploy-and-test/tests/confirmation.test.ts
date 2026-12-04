import { describe, expect, it } from "vitest";
import {
  confirmDestructive,
  sealRequestState,
  hashArgs,
  type ConfirmationContext,
} from "../src/security.js";
import { extractConfirmationToken } from "./confirm-helper.js";

const secret = "test-hmac-secret-32-bytes-minimum!!";
const alice = { orgId: "org-a", userId: "u-alice" };

function ctx(opts: {
  requestState?: string;
  inputResponses?: Record<string, unknown>;
  elicitation?: boolean;
}): ConfirmationContext {
  return {
    mcpReq: {
      inputResponses: opts.inputResponses,
      requestState: <T,>() => opts.requestState as T | undefined,
      envelope: opts.elicitation
        ? { "io.modelcontextprotocol/clientCapabilities": { elicitation: {} } }
        : {},
    },
  };
}

function text(outcome: Awaited<ReturnType<typeof confirmDestructive>>): string {
  if (outcome.confirmed) throw new Error("expected a pending confirmation");
  const r = outcome.result as { content?: { text?: string }[] };
  return r.content?.[0]?.text ?? "";
}

async function firstToken(args: Record<string, unknown>) {
  const first = await confirmDestructive({
    ctx: ctx({}), tenant: alice, tool: "remove_member", args, message: "Sure?", secret,
  });
  expect(first.confirmed).toBe(false);
  return extractConfirmationToken(text(first));
}

describe("learn-mcp-step-16 destructive-tool confirmations", () => {
  it("never runs on the first call, and runs once the token comes back", async () => {
    const token = await firstToken({ userId: "u-bob" });
    const second = await confirmDestructive({
      ctx: ctx({}), tenant: alice, tool: "remove_member",
      args: { userId: "u-bob", confirmationToken: token }, message: "Sure?", secret,
    });
    expect(second.confirmed).toBe(true);
  });

  it("refuses a token replayed by another user or another company", async () => {
    const token = await firstToken({ userId: "u-bob" });
    for (const tenant of [
      { orgId: "org-a", userId: "u-mallory" },
      { orgId: "org-b", userId: "u-alice" },
    ]) {
      const replay = await confirmDestructive({
        ctx: ctx({}), tenant, tool: "remove_member",
        args: { userId: "u-bob", confirmationToken: token }, message: "Sure?", secret,
      });
      expect(replay.confirmed).toBe(false);
      expect(text(replay)).toMatch(/does not match/);
    }
  });

  it("refuses a token reused with different arguments or for another tool", async () => {
    const token = await firstToken({ userId: "u-bob" });
    const otherArgs = await confirmDestructive({
      ctx: ctx({}), tenant: alice, tool: "remove_member",
      args: { userId: "u-carol", confirmationToken: token }, message: "Sure?", secret,
    });
    expect(otherArgs.confirmed).toBe(false);
    const otherTool = await confirmDestructive({
      ctx: ctx({}), tenant: alice, tool: "cancel_task",
      args: { userId: "u-bob", confirmationToken: token }, message: "Sure?", secret,
    });
    expect(otherTool.confirmed).toBe(false);
  });

  it("refuses an expired or tampered token", async () => {
    const argsHash = await hashArgs({ userId: "u-bob" });
    const expired = await sealRequestState(
      { ...alice, tool: "remove_member", argsHash, exp: Date.now() - 1 }, secret,
    );
    const r1 = await confirmDestructive({
      ctx: ctx({}), tenant: alice, tool: "remove_member",
      args: { userId: "u-bob", confirmationToken: expired }, message: "Sure?", secret,
    });
    expect(text(r1)).toMatch(/expired/);
    const r2 = await confirmDestructive({
      ctx: ctx({}), tenant: alice, tool: "remove_member",
      args: { userId: "u-bob", confirmationToken: `${expired.split(".")[0]}.00ff` },
      message: "Sure?", secret,
    });
    expect(text(r2)).toMatch(/signature/);
  });

  it("uses input_required with a sealed requestState when the client supports elicitation", async () => {
    const first = await confirmDestructive({
      ctx: ctx({ elicitation: true }), tenant: alice, tool: "clear_draft",
      args: {}, message: "Discard?", secret,
    });
    expect(first.confirmed).toBe(false);
    const result = (first as { result: { requestState?: string; inputRequests?: object } }).result;
    expect(typeof result.requestState).toBe("string");
    expect(result.inputRequests).toHaveProperty("confirm");

    const yes = await confirmDestructive({
      ctx: ctx({ requestState: result.requestState, inputResponses: {
        confirm: { action: "accept", content: { confirm: true } },
      } }),
      tenant: alice, tool: "clear_draft", args: {}, message: "Discard?", secret,
    });
    expect(yes.confirmed).toBe(true);

    const declined = await confirmDestructive({
      ctx: ctx({ requestState: result.requestState, inputResponses: {
        confirm: { action: "decline" },
      } }),
      tenant: alice, tool: "clear_draft", args: {}, message: "Discard?", secret,
    });
    expect(declined.confirmed).toBe(false);

    const stolen = await confirmDestructive({
      ctx: ctx({ requestState: result.requestState, inputResponses: {
        confirm: { action: "accept", content: { confirm: true } },
      } }),
      tenant: { orgId: "org-b", userId: "u-eve" }, tool: "clear_draft", args: {},
      message: "Discard?", secret,
    });
    expect(stolen.confirmed).toBe(false);
  });

  it("fails closed when no signing secret is configured", async () => {
    const r = await confirmDestructive({
      ctx: ctx({}), tenant: alice, tool: "clear_draft", args: {}, message: "Discard?",
      secret: undefined,
    });
    expect(r.confirmed).toBe(false);
    expect(text(r)).toMatch(/signing secret/);
  });
});
