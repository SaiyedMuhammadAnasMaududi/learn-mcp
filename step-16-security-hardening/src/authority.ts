import { parseTier, type TenantTier } from "./tenant.js";

export type Authority =
  | { authorized: true; role: "member" | "admin" | "owner" }
  | { authorized: false; reason: string };

/**
 * May this person still do this, right now? Background work calls this just
 * before every write, because they may have been removed or demoted since they
 * started it. Never trust a role saved in a message or Workflow.
 */
export async function checkAuthority(
  env: Env,
  actor: { orgId: string; userId: string },
  needs: "member" | "admin",
): Promise<Authority> {
  const row = await env.AUTH_DB.prepare(
    "SELECT role FROM member WHERE organizationId = ?1 AND userId = ?2 LIMIT 1",
  )
    .bind(actor.orgId, actor.userId)
    .first<{ role: string }>();
  if (!row) {
    return { authorized: false, reason: "The person who started this is no longer in the company." };
  }
  const role = row.role === "owner" || row.role === "admin" ? row.role : "member";
  if (needs === "admin" && role === "member") {
    return { authorized: false, reason: "The person who approved this is no longer an admin." };
  }
  return { authorized: true, role };
}

/** The company's current database tier, not the one saved when the work was queued. */
export async function currentTier(env: Env, orgId: string): Promise<TenantTier> {
  const row = await env.AUTH_DB.prepare("SELECT metadata FROM organization WHERE id = ?1")
    .bind(orgId)
    .first<{ metadata: string | null }>();
  return parseTier(row?.metadata ?? null);
}

/**
 * The only job that writes business data with nobody behind it: it records import
 * rows that kept failing. It may mark them as failed and nothing else.
 */
export const IMPORT_CLEANUP_SERVICE = "service:import-cleanup";
