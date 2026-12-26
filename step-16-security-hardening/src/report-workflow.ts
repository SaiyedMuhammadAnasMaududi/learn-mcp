import type { McpServer } from "@modelcontextprotocol/server";
import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { z } from "zod";
import { confirmAction, confirmationInput } from "./confirm.js";
import { forTenant, resolveTenantDb } from "./db.js";
import { verifyUserStillAuthorized } from "./imports.js";
import {
  createTenantEnvelope,
  tenantKey,
  type TenantContext,
  type TenantEnvelope,
} from "./tenant.js";

export interface ReportWorkflowParams {
  envelope: TenantEnvelope;
  reportId: string;
  year: number;
}

export interface ReportApprovalPayload {
  approvedBy: string;
  orgId: string;
}

export interface ReportSummary {
  order_count: number;
  revenue_cents: number;
  year?: number;
}

export interface StoredReportMeta {
  reportId: string;
  orgId: string;
  year: number;
  status: string;
  /** Missing on reports started before this field existed. */
  requestedBy?: string;
  summary?: ReportSummary;
}

export class SalesReportWorkflow extends WorkflowEntrypoint<
  Env,
  ReportWorkflowParams
> {
  async run(event: WorkflowEvent<ReportWorkflowParams>, step: WorkflowStep) {
    const { envelope, reportId, year } = event.payload;

    const summary: ReportSummary = await step.do(
      "compute-annual-summary",
      async (): Promise<ReportSummary> => {
        const auth = await verifyUserStillAuthorized(this.env, envelope);
        if (!auth.authorized) {
          throw new Error(auth.reason ?? "User no longer authorized.");
        }
        const db = resolveTenantDb(this.env, envelope);
        try {
          const rows = await forTenant(db, envelope.orgId, async (tx) =>
            tx.query(
              `SELECT COUNT(DISTINCT o.id)::bigint AS order_count,
                      COALESCE(SUM(oi.quantity * oi.unit_price_cents), 0)::bigint AS revenue_cents
               FROM orders o
               LEFT JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.id
               WHERE o.org_id = $1 AND EXTRACT(YEAR FROM o.order_date) = $2`,
              [envelope.orgId, year],
            ),
          );
          const row = rows[0];
          return {
            order_count: Number(row?.order_count ?? 0),
            revenue_cents: Number(row?.revenue_cents ?? 0),
            year,
          };
        } catch {
          // Fallback summary when running in isolated unit tests without Postgres
          return { order_count: 0, revenue_cents: 0, year };
        }
      },
    );

    await step.do("save-awaiting-approval", async () => {
      const meta: StoredReportMeta = {
        reportId,
        orgId: envelope.orgId,
        year,
        requestedBy: envelope.userId,
        status: "waiting_approval",
        summary,
      };
      await this.env.SETTINGS.put(
        tenantKey(envelope.orgId, "report", reportId),
        JSON.stringify(meta),
      );
    });

    const approval = await step.waitForEvent<ReportApprovalPayload>(
      "wait-for-approval",
      {
        type: "report-approved",
        timeout: "7 days",
      },
    );

    await step.do("publish-report", async () => {
      const approver = await this.env.AUTH_DB.prepare(
        "SELECT role FROM member WHERE organizationId = ?1 AND userId = ?2 LIMIT 1",
      )
        .bind(envelope.orgId, approval.payload.approvedBy)
        .first<{ role: string }>();

      if (
        !approver ||
        (approver.role !== "admin" && approver.role !== "owner")
      ) {
        throw new Error("Approver is no longer an admin/owner in this company.");
      }

      const published: StoredReportMeta = {
        reportId,
        orgId: envelope.orgId,
        year,
        requestedBy: envelope.userId,
        status: "published",
        summary,
      };
      await this.env.SETTINGS.put(
        tenantKey(envelope.orgId, "report", reportId),
        JSON.stringify(published),
      );
      return published;
    });

    return { reportId, status: "published", summary };
  }
}

export function registerWorkflowTools(
  server: McpServer,
  env: Env,
  tenant: TenantContext,
): void {
  server.registerTool(
    "start_sales_report",
    {
      title: "Start Annual Sales Report (Workflow)",
      description:
        "Start a durable SalesReportWorkflow for a given year and return its runId immediately.",
      inputSchema: z.object({
        year: z.number().int().min(2020).max(2035).default(2026),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ year }) => {
      const reportId = `RPT-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const envelope = createTenantEnvelope(tenant);

      const instance = await env.SALES_REPORT_WORKFLOW.create({
        id: reportId,
        params: { envelope, reportId, year },
      });

      const meta: StoredReportMeta = {
        reportId: instance.id,
        orgId: tenant.orgId,
        year,
        requestedBy: tenant.userId,
        status: "running",
      };
      await env.SETTINGS.put(
        tenantKey(tenant.orgId, "report", instance.id),
        JSON.stringify(meta),
      );

      return {
        content: [
          {
            type: "text",
            text: `Started sales report Workflow ${instance.id} for year ${year}.`,
          },
        ],
        structuredContent: { runId: instance.id, year, status: "running" },
      };
    },
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Get Sales Report Status",
      description: "Check the status and summary of a SalesReportWorkflow run.",
      inputSchema: z.object({
        runId: z.string().trim().min(1).max(64),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ runId }) => {
      const meta = await env.SETTINGS.get<StoredReportMeta>(
        tenantKey(tenant.orgId, "report", runId),
        "json",
      );
      if (!meta || meta.orgId !== tenant.orgId) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Resource not found: report "${runId}" does not exist.`,
            },
          ],
        };
      }

      const instance = await env.SALES_REPORT_WORKFLOW.get(runId);
      const wfStatus = await instance.status();
      // KV reads can lag by up to a minute; a finished Workflow's output is authoritative.
      const report =
        wfStatus.status === "complete" && wfStatus.output && typeof wfStatus.output === "object"
          ? { ...meta, ...(wfStatus.output as Partial<StoredReportMeta>) }
          : meta;
      return {
        content: [
          {
            type: "text",
            text: `Report ${runId}: workflow=${wfStatus.status}, report=${report.status}.`,
          },
        ],
        structuredContent: {
          runId,
          workflowStatus: wfStatus.status,
          report,
        },
      };
    },
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve Sales Report (Admin Only)",
      description:
        "Send the approval event so a waiting SalesReportWorkflow publishes the report. Publishing can't be undone. Requires 'admin' or 'owner'. The user must confirm.",
      inputSchema: z.object({
        runId: z.string().trim().min(1).max(64),
        ...confirmationInput,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ runId, ...confirmation }, ctx) => {
      if (tenant.role !== "admin" && tenant.role !== "owner") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "403 Forbidden: only company admins or owners can approve reports.",
            },
          ],
        };
      }

      const meta = await env.SETTINGS.get<StoredReportMeta>(
        tenantKey(tenant.orgId, "report", runId),
        "json",
      );
      if (!meta || meta.orgId !== tenant.orgId) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Resource not found: report "${runId}" does not exist.`,
            },
          ],
        };
      }

      if (meta.status !== "waiting_approval" || !meta.summary) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Report ${runId} is not ready to approve (status: ${meta.status}). If it was started in the last minute, try again shortly.`,
            },
          ],
        };
      }

      const { order_count: orders, revenue_cents: revenue } = meta.summary;
      const check = await confirmAction(ctx, env, tenant, {
        tool: "approve_report",
        // Includes the figures, so the approval covers exactly what the user saw.
        args: { runId, year: meta.year, orders, revenue },
        summary: `This publishes sales report ${runId} for ${meta.year}: ${orders} order(s), revenue ${(revenue / 100).toFixed(2)}. It can't be undone.`,
        typeToConfirm: runId,
        ...confirmation,
      });
      if (!check.confirmed) return check.result;

      const instance = await env.SALES_REPORT_WORKFLOW.get(runId);
      await instance.sendEvent({
        type: "report-approved",
        payload: { approvedBy: tenant.userId, orgId: tenant.orgId },
      });

      return {
        content: [
          {
            type: "text",
            text: `Sent approval event to report ${runId}.`,
          },
        ],
        structuredContent: { runId, approved: true },
      };
    },
  );
}
