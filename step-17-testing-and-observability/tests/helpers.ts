import { env } from "cloudflare:test";
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import initialSql from "../migrations/0001_better_auth.sql?raw";
import upgradeSql from "../migrations/0002_better_auth_1_7.sql?raw";
import rateLimitSql from "../migrations/0003_rate_limit.sql?raw";

export const ORIGIN = "https://example.com";
export const ALL_SCOPES = "sales:read sales:write company:admin";

/** Every auth migration without comments, ready to split on ";". */
export const schemaSql = `${initialSql}\n${upgradeSql}\n${rateLimitSql}`.replace(/^--.*$/gm, "");

export async function applyAuthMigrations(): Promise<void> {
  for (const statement of schemaSql.split(";").map((s) => s.trim()).filter(Boolean)) {
    await env.AUTH_DB.prepare(statement).run();
  }
}

let signingKey: Promise<CryptoKey> | undefined;

/** A signing key this server trusts: its public half is in the jwks table. */
async function trustedKey(): Promise<CryptoKey> {
  const { publicKey, privateKey } = await generateKeyPair("EdDSA", { extractable: true });
  await env.AUTH_DB.prepare(
    "INSERT INTO jwks (id, publicKey, privateKey, createdAt, alg) VALUES ('test-key', ?1, 'unused', ?2, 'EdDSA')",
  )
    .bind(JSON.stringify(await exportJWK(publicKey)), new Date().toISOString())
    .run();
  return privateKey;
}

/** Sign an access token like Better Auth's. Set a claim to undefined to leave it out. */
export async function mintToken(
  claims: JWTPayload,
  options: { typ?: string; key?: CryptoKey } = {},
): Promise<string> {
  const key = options.key ?? (await (signingKey ??= trustedKey()));
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: `${ORIGIN}/api/auth`,
    aud: `${ORIGIN}/mcp`,
    iat: now,
    exp: now + 900,
    client_id: "c1",
    scope: ALL_SCOPES,
    ...claims,
  })
    .setProtectedHeader({ alg: "EdDSA", kid: "test-key", typ: options.typ ?? "at+jwt" })
    .sign(key);
}

/** Authorization header for a token fixture: the user and company in its row, as a signed token. */
export async function bearer(fixture: string): Promise<string> {
  const row = await env.AUTH_DB.prepare(
    "SELECT userId, referenceId FROM oauthAccessToken WHERE token = ?1",
  )
    .bind(fixture)
    .first<{ userId: string; referenceId: string }>();
  if (!row) throw new Error(`No token fixture "${fixture}".`);
  return `Bearer ${await mintToken({ sub: row.userId, org_id: row.referenceId })}`;
}

type Call = (args: Record<string, unknown>) => Promise<any>; // any: raw JSON-RPC responses

/** Make a confirmed call the way a client without forms does: ask, then send the token back. */
export async function confirmTwice(call: Call, args: Record<string, unknown> = {}): Promise<any> {
  const { confirmationToken, typeToConfirm } = (await call(args)).result.structuredContent;
  return call({ ...args, confirmationToken, confirmationText: typeToConfirm });
}
