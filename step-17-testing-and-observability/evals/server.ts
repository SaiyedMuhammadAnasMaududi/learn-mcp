// Talks to the server being tested: signs in as the eval user and lists its tools.
import { createHash, randomBytes } from "node:crypto";
import type { ToolInfo } from "./grade.ts";

const REDIRECT = "https://evals.invalid/callback"; // never opened: we read the code from the URL

/**
 * Get an access token the way a real client does (register, sign in, consent).
 * It asks for sales:read only, so the server refuses every write, whatever the
 * model tries.
 */
export async function signIn(server: string, email: string, password: string): Promise<string> {
  let cookie = "";
  const post = async (path: string, body: unknown) => {
    const response = await fetch(`${server}/api/auth${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Origin: server, cookie },
      body: JSON.stringify(body),
    });
    // The status only: a response body could hold a token.
    if (!response.ok) throw new Error(`Sign-in failed at ${path} (HTTP ${response.status}).`);
    return response;
  };

  const { client_id: clientId } = (await (
    await post("/oauth2/register", {
      client_name: "Stockroom evals",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
    })
  ).json()) as { client_id: string };

  const signedIn = await post("/sign-in/email", { email, password });
  cookie = signedIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    scope: "sales:read",
    state: randomBytes(8).toString("hex"),
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: `${server}/mcp`,
  });
  const authorize = await fetch(`${server}/api/auth/oauth2/authorize?${query}`, {
    headers: { cookie },
    redirect: "manual",
  });
  // Browsers get a redirect; scripts may get the same address as JSON.
  const next =
    authorize.headers.get("location") ?? ((await authorize.json()) as { url?: string }).url ?? "";
  const consentUrl = new URL(next, server);
  const consented = (await (
    await post("/oauth2/consent", { accept: true, oauth_query: consentUrl.search.slice(1) })
  ).json()) as { url: string };
  const code = new URL(consented.url).searchParams.get("code");
  if (!code) throw new Error("Sign-in failed: the server returned no code.");

  const token = await fetch(`${server}/api/auth/oauth2/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
      resource: `${server}/mcp`,
    }),
  });
  if (!token.ok) throw new Error(`Sign-in failed at the token step (HTTP ${token.status}).`);
  return ((await token.json()) as { access_token: string }).access_token;
}

interface ListedTool {
  name: string;
  description?: string;
  inputSchema: ToolInfo["inputSchema"];
  annotations?: { readOnlyHint?: boolean };
  _meta?: { ui?: { resourceUri?: string } };
}

export function toToolInfo(tool: ListedTool): ToolInfo {
  return {
    name: tool.name,
    description: tool.description ?? "",
    readOnly: tool.annotations?.readOnlyHint === true,
    inputSchema: tool.inputSchema,
    widget: tool._meta?.ui?.resourceUri,
  };
}

export async function listTools(server: string, token: string): Promise<ToolInfo[]> {
  const tools: ListedTool[] = [];
  let cursor: string | undefined;
  do {
    const response = await fetch(`${server}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: cursor ? { cursor } : {} }),
    });
    if (!response.ok) throw new Error(`tools/list failed (HTTP ${response.status}).`);
    const raw = await response.text();
    const data = raw.split("\n").find((line) => line.startsWith("data: "));
    const { result } = JSON.parse(data ? data.slice("data: ".length) : raw) as {
      result: { tools: ListedTool[]; nextCursor?: string };
    };
    tools.push(...result.tools);
    cursor = result.nextCursor;
  } while (cursor);
  return tools.map(toToolInfo);
}
