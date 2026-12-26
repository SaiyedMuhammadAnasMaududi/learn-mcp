import type { AuthInfo } from "@modelcontextprotocol/server";
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";

const KEY_GRACE_MS = 24 * 60 * 60 * 1000;

/** The facts we trust from a verified access token. */
export interface VerifiedAccessToken {
  userId: string;
  /** The company the user connected. Membership is still checked in the database. */
  orgId: string;
  clientId: string;
  scopes: string[];
  expiresAt: number;
}

/**
 * Verify a Bearer token issued by this Worker's Better Auth OAuth provider.
 *
 * Only signed JWT access tokens are accepted. Better Auth issues one when the
 * client names our /mcp as the `resource` (RFC 8707), which MCP requires. Without
 * it Better Auth issues an opaque token bound to no server, so we refuse those.
 *
 * Returns null when any check fails.
 */
export async function verifyAccessToken(
  token: string,
  env: Env,
  origin: string,
): Promise<VerifiedAccessToken | null> {
  if (token.split(".").length !== 3) return null;

  const rows = await env.AUTH_DB.prepare(
    "SELECT id, publicKey, alg, expiresAt FROM jwks",
  ).all<{
    id: string;
    publicKey: string;
    alg: string | null;
    expiresAt: string | null;
  }>();
  // A replaced key signs nothing new, and its last tokens expired long before a day passes.
  const live = rows.results.filter(
    (row) => !row.expiresAt || Date.parse(row.expiresAt) + KEY_GRACE_MS > Date.now(),
  );
  if (live.length === 0) return null;
  const keys = live.map((row) => ({
    ...(JSON.parse(row.publicKey) as Record<string, unknown>),
    kid: row.id,
    ...(row.alg ? { alg: row.alg } : {}),
  }));

  try {
    const { payload } = await jwtVerify(token, createLocalJWKSet({ keys } as JSONWebKeySet), {
      issuer: `${origin}/api/auth`,
      audience: `${origin}/mcp`,
      typ: "at+jwt", // an access token, never an ID token signed with the same key
      requiredClaims: ["exp", "sub", "org_id", "client_id"],
    });

    // This server only: a token that also names another server could be replayed there.
    const audiences = [payload.aud ?? []].flat();
    if (!audiences.every((aud) => aud.startsWith(`${origin}/`))) return null;

    const { sub, exp, org_id: orgId, client_id: clientId, scope } = payload;
    if (!sub || !exp || typeof orgId !== "string" || !orgId || typeof clientId !== "string") {
      return null;
    }
    return {
      userId: sub,
      orgId,
      clientId,
      scopes: typeof scope === "string" ? scope.split(" ").filter(Boolean) : [],
      expiresAt: exp,
    };
  } catch {
    return null; // bad signature, wrong issuer, audience or type, or expired
  }
}

/**
 * What the MCP SDK and our tools see. The raw token is left out on purpose, so
 * no tool can pass it to another service.
 */
export function toAuthInfo(verified: VerifiedAccessToken, origin: string): AuthInfo {
  return {
    token: "redacted",
    clientId: verified.clientId,
    scopes: verified.scopes,
    expiresAt: verified.expiresAt,
    resource: new URL(`${origin}/mcp`),
    resourceMetadataUrl: `${origin}/.well-known/oauth-protected-resource`,
  };
}
