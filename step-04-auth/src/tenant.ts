import { verifyAccessToken } from "./access-token.js";
export interface CallerContext {
  userId: string;
  orgId: string;
  role: "admin" | "owner" | "member";
}

export class UnauthorizedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnauthorizedError";
  }
}

/**
 * Resolve and verify the caller's identity, chosen company (orgId), and current
 * role from the Bearer token and D1 membership table on every request.
 */
export async function resolveCallerContext(
  request: Request,
  env: Env,
): Promise<CallerContext> {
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

  // Re-check membership and role in D1 on every request so demotion/removal
  // takes effect immediately on the next call.
  const memberRow = tokenRow.referenceId
    ? await env.AUTH_DB.prepare(
        "SELECT organizationId, role FROM member WHERE userId = ?1 AND organizationId = ?2 LIMIT 1",
      )
        .bind(tokenRow.userId, tokenRow.referenceId)
        .first<{ organizationId: string; role: string }>()
    : await env.AUTH_DB.prepare(
        "SELECT organizationId, role FROM member WHERE userId = ?1 ORDER BY createdAt ASC LIMIT 1",
      )
        .bind(tokenRow.userId)
        .first<{ organizationId: string; role: string }>();

  if (!memberRow) {
    throw new UnauthorizedError("User is not a member of the requested organization.");
  }

  const normalizedRole =
    memberRow.role === "owner" || memberRow.role === "admin"
      ? memberRow.role
      : "member";

  return {
    userId: tokenRow.userId,
    orgId: memberRow.organizationId,
    role: normalizedRole,
  };
}
