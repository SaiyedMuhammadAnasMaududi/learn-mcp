import { verifyAccessToken } from "./access-token.js";
export type TenantTier = "shared" | "enterprise";

export interface TenantContext {
  orgId: string;
  userId: string;
  role: "admin" | "owner" | "member";
  tier: TenantTier;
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
  requestId = crypto.randomUUID(),
): TenantEnvelope {
  return {
    orgId: tenant.orgId,
    userId: tenant.userId,
    requestId,
    tier: tenant.tier,
  };
}

function parseTier(metadataJson: string | null): TenantTier {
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

/**
 * Resolve { orgId, userId, role, tier } once per request from the verified
 * Bearer token and D1 membership + organization tables.
 */
export async function resolveTenantContext(
  request: Request,
  env: Env,
): Promise<TenantContext> {
  const authHeader = request.headers.get("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw new UnauthorizedError("Missing Bearer token.");
  }

  const token = authHeader.slice("Bearer ".length).trim();
  if (!token) {
    throw new UnauthorizedError("Empty Bearer token.");
  }

  const verified = await verifyAccessToken(token, env, new URL(request.url).origin);
  if (!verified) {
    throw new UnauthorizedError("Invalid, expired or unknown access token.");
  }
  const tokenRow = { userId: verified.userId, referenceId: verified.orgId };

  const row = tokenRow.referenceId
    ? await env.AUTH_DB.prepare(
        `SELECT m.organizationId, m.role, o.metadata
         FROM member m
         JOIN organization o ON o.id = m.organizationId
         WHERE m.userId = ?1 AND m.organizationId = ?2
         LIMIT 1`,
      )
        .bind(tokenRow.userId, tokenRow.referenceId)
        .first<{ organizationId: string; role: string; metadata: string | null }>()
    : await env.AUTH_DB.prepare(
        `SELECT m.organizationId, m.role, o.metadata
         FROM member m
         JOIN organization o ON o.id = m.organizationId
         WHERE m.userId = ?1
         ORDER BY m.createdAt ASC
         LIMIT 1`,
      )
        .bind(tokenRow.userId)
        .first<{ organizationId: string; role: string; metadata: string | null }>();

  if (!row) {
    throw new UnauthorizedError("User is not a member of the requested company.");
  }

  const role =
    row.role === "owner" || row.role === "admin" ? row.role : "member";

  return {
    orgId: row.organizationId,
    userId: tokenRow.userId,
    role,
    tier: parseTier(row.metadata),
  };
}
