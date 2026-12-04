import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import schemaSql from "../migrations/0001_better_auth.sql?raw";
import { verifyUserStillAuthorized } from "../src/imports.js";
import { approverStillAuthorized } from "../src/report-workflow.js";

// Stale authority: background work can run long after the request that
// started it. These tests change a user's membership mid-run and prove the
// next consequential action re-reads D1 instead of trusting the old role.
describe("learn-mcp-step-16 stale authority in background work", () => {
  const now = new Date().toISOString();

  beforeAll(async () => {
    for (const stmt of schemaSql.split(";").map((s: string) => s.trim()).filter(Boolean)) {
      await env.AUTH_DB.prepare(stmt).run();
    }
    await env.AUTH_DB.batch([
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES ('org-auth', 'Authority Co', 'authority-co', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u-boss', 'Boss', 'boss@co.pk', 1, ?1, ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES ('m-boss', 'org-auth', 'u-boss', 'admin', ?1)",
      ).bind(now),
    ]);
  });

  it("refuses to publish once the approver is demoted, then once removed", async () => {
    expect(await approverStillAuthorized(env, "org-auth", "u-boss")).toEqual({ authorized: true });

    await env.AUTH_DB.prepare(
      "UPDATE member SET role = 'member' WHERE organizationId = 'org-auth' AND userId = 'u-boss'",
    ).run();
    const demoted = await approverStillAuthorized(env, "org-auth", "u-boss");
    expect(demoted.authorized).toBe(false);
    if (!demoted.authorized) expect(demoted.reason).toMatch(/demoted/);

    // A demoted user is still a member, so their own queued imports continue...
    expect((await verifyUserStillAuthorized(env, {
      orgId: "org-auth", userId: "u-boss", requestId: "r1", tier: "shared",
    })).authorized).toBe(true);

    await env.AUTH_DB.prepare(
      "DELETE FROM member WHERE organizationId = 'org-auth' AND userId = 'u-boss'",
    ).run();
    // ...but once removed, both the approval and the queued work stop.
    expect((await approverStillAuthorized(env, "org-auth", "u-boss")).authorized).toBe(false);
    expect((await verifyUserStillAuthorized(env, {
      orgId: "org-auth", userId: "u-boss", requestId: "r2", tier: "shared",
    })).authorized).toBe(false);
  });

  it("never lets a user approve for a company they don't belong to", async () => {
    expect((await approverStillAuthorized(env, "org-someone-else", "u-boss")).authorized).toBe(false);
  });
});
