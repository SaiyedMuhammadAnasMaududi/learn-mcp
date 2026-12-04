import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";

/**
 * Who an access token belongs to. `orgId` is set when the token was issued
 * for a specific company (opaque tokens carry it as `referenceId`).
 */
export interface VerifiedAccessToken {
  userId: string;
  orgId: string | null;
}

/**
 * Verify a Bearer token issued by this Worker's Better Auth OAuth provider.
 *
 * Better Auth issues two kinds of access token:
 * - a signed JWT when the client asks for a resource (RFC 8707), which is
 *   what Claude and ChatGPT do: `resource=<this server>/mcp`. We check the
 *   signature against the public keys in D1, the issuer, the expiry, and that
 *   the audience is THIS server's /mcp, so a token for another server is refused;
 * - an opaque token otherwise, stored in D1 as a SHA-256 hash (never in plain
 *   text), which we look up by hashing what the caller sent.
 *
 * Returns null when the token is not valid.
 */
export async function verifyAccessToken(
  token: string,
  env: Env,
  origin: string,
): Promise<VerifiedAccessToken | null> {
  if (token.split(".").length === 3) return verifyJwt(token, env, origin);
  return verifyOpaque(token, env);
}

async function verifyJwt(
  token: string,
  env: Env,
  origin: string,
): Promise<VerifiedAccessToken | null> {
  const rows = await env.AUTH_DB.prepare("SELECT id, publicKey, alg, crv FROM jwks").all<{
    id: string;
    publicKey: string;
    alg: string | null;
    crv: string | null;
  }>();
  const keys = rows.results.map((row) => ({
    ...(JSON.parse(row.publicKey) as Record<string, unknown>),
    kid: row.id,
    ...(row.alg ? { alg: row.alg } : {}),
  }));
  if (keys.length === 0) return null;

  try {
    const { payload } = await jwtVerify(token, createLocalJWKSet({ keys } as JSONWebKeySet), {
      issuer: `${origin}/api/auth`,
      audience: `${origin}/mcp`,
    });
    if (typeof payload.sub !== "string" || !payload.sub) return null;
    return { userId: payload.sub, orgId: null };
  } catch {
    return null; // bad signature, wrong issuer or audience, or expired
  }
}

async function verifyOpaque(token: string, env: Env): Promise<VerifiedAccessToken | null> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const hashed = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

  // Tests insert readable tokens like "tok-a"; only the test config turns that on.
  const candidates = env.TEST_RAW_TOKENS === "1" ? [hashed, token] : [hashed];
  for (const value of candidates) {
    const row = await env.AUTH_DB.prepare(
      "SELECT userId, referenceId, expiresAt FROM oauthAccessToken WHERE token = ?1 LIMIT 1",
    )
      .bind(value)
      .first<{ userId: string | null; referenceId: string | null; expiresAt: string | null }>();
    if (!row) continue;
    if (!row.userId) return null;
    if (row.expiresAt && new Date(row.expiresAt).getTime() <= Date.now()) return null;
    return { userId: row.userId, orgId: row.referenceId };
  }
  return null;
}
