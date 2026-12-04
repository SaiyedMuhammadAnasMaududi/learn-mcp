// Drives the two-call confirmation fallback in tests: the first call returns a
// recoverable error with a sealed confirmationToken, the second call sends the
// token back with exactly the same arguments.
type ToolCallShape = {
  result?: { isError?: boolean; content?: { text?: string }[] };
};

export function extractConfirmationToken(text: string | undefined): string {
  const match = /confirmationToken: "([^"]+)"/.exec(text ?? "");
  if (!match) throw new Error(`No confirmationToken in: ${text}`);
  return match[1];
}

export async function callConfirmed<R>(
  callMcp: (
    bearer: string,
    id: number,
    method: string,
    params?: Record<string, unknown>,
  ) => Promise<R>,
  bearer: string,
  id: number,
  name: string,
  args: Record<string, unknown>,
): Promise<R> {
  const first = (await callMcp(bearer, id, "tools/call", {
    name,
    arguments: args,
  })) as ToolCallShape;
  if (first.result?.isError !== true) {
    throw new Error(`${name} ran without asking for confirmation`);
  }
  const confirmationToken = extractConfirmationToken(
    first.result?.content?.[0]?.text,
  );
  return callMcp(bearer, id + 1000, "tools/call", {
    name,
    arguments: { ...args, confirmationToken },
  });
}
