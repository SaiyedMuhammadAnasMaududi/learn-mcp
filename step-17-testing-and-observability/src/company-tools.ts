import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { confirmAction, confirmationInput, quote } from "./confirm.js";
import { tenantKey, type TenantContext } from "./tenant.js";
import { recordId } from "./validation.js";

export interface CompanySettings {
  currency: string;
  defaultPageSize: number;
  allowOrderCreation: boolean;
}

const DEFAULT_SETTINGS: CompanySettings = {
  currency: "PKR",
  defaultPageSize: 10,
  allowOrderCreation: true,
};

export async function getCompanySettings(kv: KVNamespace, orgId: string): Promise<CompanySettings> {
  return (await kv.get<CompanySettings>(tenantKey(orgId, "settings"), "json")) ?? DEFAULT_SETTINGS;
}

export const ORDERS_DISABLED = "New orders are turned off in your company's settings.";

export function registerCompanyTools(
  server: McpServer,
  env: Env,
  tenant: TenantContext,
): void {
  server.registerTool(
    "list_my_companies",
    {
      title: "List My Companies",
      description:
        "List all companies the signed-in user belongs to, along with their role and active company.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        activeOrgId: z.string(),
        companies: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            role: z.string(),
          }),
        ),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const rows = await env.AUTH_DB.prepare(
        `SELECT o.id, o.name, m.role
         FROM member m
         JOIN organization o ON o.id = m.organizationId
         WHERE m.userId = ?1
         ORDER BY o.name ASC`,
      )
        .bind(tenant.userId)
        .all<{ id: string; name: string; role: string }>();

      const companies = rows.results ?? [];
      return {
        content: [
          {
            type: "text",
            text: `You belong to ${companies.length} company(ies). Active: ${tenant.orgId}.`,
          },
        ],
        structuredContent: { activeOrgId: tenant.orgId, companies },
      };
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Get Company Settings",
      description: "Fetch settings for your active company from Workers KV.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        orgId: z.string(),
        tier: z.string(),
        settings: z.object({
          currency: z.string(),
          defaultPageSize: z.number(),
          allowOrderCreation: z.boolean(),
        }),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const settings = await getCompanySettings(env.SETTINGS, tenant.orgId);
      return {
        content: [
          {
            type: "text",
            text: `Settings for ${tenant.orgId}: currency=${settings.currency}.`,
          },
        ],
        structuredContent: { orgId: tenant.orgId, tier: tenant.tier, settings },
      };
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update Company Settings (Admin Only)",
      description:
        "Update settings for your active company. Requires 'admin' or 'owner' role. The user must confirm.",
      inputSchema: z.strictObject({
        currency: z.enum(["PKR", "USD", "EUR", "GBP"]).optional(),
        defaultPageSize: z.number().int().min(5).max(25).optional(),
        allowOrderCreation: z.boolean().optional(),
        ...confirmationInput,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ confirmationToken, confirmationText, ...updates }, ctx) => {
      if (tenant.role !== "admin" && tenant.role !== "owner") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "403 Forbidden: only company admins or owners can update company settings.",
            },
          ],
        };
      }
      const key = tenantKey(tenant.orgId, "settings");
      const existing = await getCompanySettings(env.SETTINGS, tenant.orgId);
      const merged: CompanySettings = {
        currency: updates.currency ?? existing.currency,
        defaultPageSize: updates.defaultPageSize ?? existing.defaultPageSize,
        allowOrderCreation:
          updates.allowOrderCreation ?? existing.allowOrderCreation,
      };
      const changes = (Object.keys(merged) as Array<keyof CompanySettings>)
        .filter((name) => merged[name] !== existing[name])
        .map((name) => `${name} from ${existing[name]} to ${merged[name]}`);
      if (changes.length === 0) {
        return { content: [{ type: "text", text: "The settings already have these values." }] };
      }
      const check = await confirmAction(ctx, env, tenant, {
        tool: "update_company_settings",
        args: { existing, merged },
        summary: `This changes settings for everyone in your company: ${changes.join("; ")}.`,
        typeToConfirm: "UPDATE",
        confirmationToken,
        confirmationText,
      });
      if (!check.confirmed) return check.result;
      await env.SETTINGS.put(key, JSON.stringify(merged));
      return {
        content: [{ type: "text", text: `Updated settings for ${tenant.orgId}.` }],
        structuredContent: { orgId: tenant.orgId, settings: merged },
      };
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove Company Member (Admin Only)",
      description:
        "Remove a user from your active company. Requires 'admin' or 'owner'. The user must confirm.",
      inputSchema: z.strictObject({
        userId: recordId,
        ...confirmationInput,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ userId, ...confirmation }, ctx) => {
      if (tenant.role !== "admin" && tenant.role !== "owner") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "403 Forbidden: only company admins or owners can remove members.",
            },
          ],
        };
      }
      const target = await env.AUTH_DB.prepare(
        `SELECT m.role, u.name, u.email FROM member m JOIN user u ON u.id = m.userId
         WHERE m.organizationId = ?1 AND m.userId = ?2`,
      )
        .bind(tenant.orgId, userId)
        .first<{ role: string; name: string; email: string }>();
      if (!target) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Resource not found: user "${userId}" is not in your company.`,
            },
          ],
        };
      }
      if (target.role === "owner" && tenant.role !== "owner") {
        return {
          isError: true,
          content: [{ type: "text", text: "403 Forbidden: only an owner can remove an owner." }],
        };
      }

      const check = await confirmAction(ctx, env, tenant, {
        tool: "remove_member",
        args: { userId },
        summary: `This removes ${quote(target.name)} (${quote(target.email)}, ${target.role}) from your company. They lose access immediately.`,
        typeToConfirm: "REMOVE",
        ...confirmation,
      });
      if (!check.confirmed) return check.result;

      // One statement, so two admins removing each other can't leave nobody in charge.
      const res = await env.AUTH_DB.prepare(
        `DELETE FROM member WHERE organizationId = ?1 AND userId = ?2
         AND (role NOT IN ('admin', 'owner') OR EXISTS (
           SELECT 1 FROM member other WHERE other.organizationId = ?1
           AND other.userId <> ?2 AND other.role IN ('admin', 'owner')))`,
      )
        .bind(tenant.orgId, userId)
        .run();
      if (!res.meta.changes) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Nothing was changed. This is the company's last admin. Make someone else an admin first.",
            },
          ],
        };
      }
      return {
        content: [{ type: "text", text: `Removed user ${userId}.` }],
        structuredContent: { removed: true, userId },
      };
    },
  );
}
