import { verifyAccessToken, type VerifiedAccessToken } from "./access-token.js";

export type TenantTier = "shared" | "enterprise";

export interface TenantContext {
  orgId: string;
  userId: string;
  role: "admin" | "owner" | "member";
  tier: TenantTier;
  /** Follows one request into its logs, queue messages and Workflows. */
  requestId?: string;
}

export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
  tier: TenantTier;
}

export class UnauthorizedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnauthorizedError";
  }
}

/** The token is genuine, but this user may not use this company. */
export class ForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ForbiddenError";
  }
}

/**
 * Build a tenant-scoped KV or cache key: org:<orgId>:<part1>:<part2>...
 */
export function tenantKey(orgId: string, ...parts: string[]): string {
  if (!orgId) {
    throw new Error("tenantKey requires a non-empty orgId");
  }
  return ["org", orgId, ...parts].join(":");
}

/**
 * Build a tenant-scoped Durable Object name.
 */
export function tenantObjectName(orgId: string, userId?: string): string {
  if (!orgId) {
    throw new Error("tenantObjectName requires a non-empty orgId");
  }
  return userId ? `org:${orgId}:user:${userId}` : `org:${orgId}`;
}

export function createTenantEnvelope(
  tenant: TenantContext,
  requestId: string = tenant.requestId ?? crypto.randomUUID(),
): TenantEnvelope {
  return {
    orgId: tenant.orgId,
    userId: tenant.userId,
    requestId,
    tier: tenant.tier,
  };
}

export function parseTier(metadataJson: string | null): TenantTier {
  if (!metadataJson) {
    return "shared";
  }
  try {
    const parsed = JSON.parse(metadataJson) as { tier?: unknown };
    return parsed.tier === "enterprise" ? "enterprise" : "shared";
  } catch {
    return "shared";
  }
}

/** Check the request's Bearer token (issuer, audience, type, expiry). Throws a 401 error. */
export async function authenticate(request: Request, env: Env): Promise<VerifiedAccessToken> {
  const token = /^Bearer +(\S+)$/i.exec(request.headers.get("Authorization") ?? "")?.[1];
  if (!token) {
    throw new UnauthorizedError("Missing Bearer token. Connect to Stockroom and sign in.");
  }
  const verified = await verifyAccessToken(token, env, new URL(request.url).origin);
  if (!verified) {
    throw new UnauthorizedError(
      "The access token is invalid, expired or was issued for another server. Sign in again.",
    );
  }
  return verified;
}

/**
 * Resolve { orgId, userId, role, tier } once per request. The token says which
 * user and company; the database says whether that is still true, and the role.
 */
export async function resolveTenantContext(
  verified: VerifiedAccessToken,
  env: Env,
): Promise<TenantContext> {
  const row = await env.AUTH_DB.prepare(
    `SELECT m.organizationId, m.role, o.metadata
     FROM member m
     JOIN organization o ON o.id = m.organizationId
     WHERE m.userId = ?1 AND m.organizationId = ?2
     LIMIT 1`,
  )
    .bind(verified.userId, verified.orgId)
    .first<{ organizationId: string; role: string; metadata: string | null }>();

  if (!row) {
    throw new ForbiddenError("You are not a member of this company.");
  }

  return {
    orgId: row.organizationId,
    userId: verified.userId,
    role: row.role === "owner" || row.role === "admin" ? row.role : "member",
    tier: parseTier(row.metadata),
  };
}
