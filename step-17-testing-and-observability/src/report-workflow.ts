import type { McpServer } from "@modelcontextprotocol/server";
import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { z } from "zod";
import { checkAuthority, currentTier } from "./authority.js";
import { confirmAction, confirmationInput } from "./confirm.js";
import { forTenant, resolveTenantDb } from "./db.js";
import { errorType, logEvent, withSpan } from "./telemetry.js";
import {
  createTenantEnvelope,
  tenantKey,
  type TenantContext,
  type TenantEnvelope,
} from "./tenant.js";
import { reportId as reportIdSchema } from "./validation.js";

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
  /** Why the report stopped early, if it did. */
  stoppedReason?: string;
  summary?: ReportSummary;
}

export class SalesReportWorkflow extends WorkflowEntrypoint<
  Env,
  ReportWorkflowParams
> {
  async run(event: WorkflowEvent<ReportWorkflowParams>, step: WorkflowStep) {
    const { envelope, reportId, year } = event.payload;
    const about = { requestId: envelope.requestId, orgId: envelope.orgId, reportId };
    // Every step runs in here, so a failing try is logged and each step has a span.
    const observed = <T>(name: string, work: () => Promise<T>) => async (): Promise<T> => {
      const started = Date.now();
      try {
        const value = await withSpan("workflow.step", { "workflow.step": name, "org.id": envelope.orgId }, work);
        logEvent("log", "report_step", { ...about, step: name, durationMs: Date.now() - started });
        return value;
      } catch (error) {
        logEvent("error", "report_step_failed", { ...about, step: name, errorType: errorType(error) });
        throw error;
      }
    };
    const save = (meta: Pick<StoredReportMeta, "status" | "summary" | "stoppedReason">) =>
      this.env.SETTINGS.put(
        tenantKey(envelope.orgId, "report", reportId),
        JSON.stringify({ reportId, orgId: envelope.orgId, year, requestedBy: envelope.userId, ...meta }),
      );
    // Called inside each step, right before it reads or writes for someone.
    const requireAuthority = async (userId: string, needs: "member" | "admin") => {
      const auth = await checkAuthority(this.env, { orgId: envelope.orgId, userId }, needs);
      if (auth.authorized) return;
      await save({ status: "stopped", stoppedReason: auth.reason });
      throw new NonRetryableError(auth.reason);
    };

    const summary: ReportSummary = await step.do(
      "compute-annual-summary",
      observed("compute-annual-summary", async (): Promise<ReportSummary> => {
        await requireAuthority(envelope.userId, "member");
        const db = resolveTenantDb(this.env, { tier: await currentTier(this.env, envelope.orgId) });
        // If the query fails, the step fails and retries. It must never report zero sales.
        const [row] = await forTenant(db, envelope.orgId, async (tx) =>
          tx.query(
            `SELECT COUNT(DISTINCT o.id)::bigint AS order_count,
                    COALESCE(SUM(oi.quantity * oi.unit_price_cents), 0)::bigint AS revenue_cents
             FROM orders o
             LEFT JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.id
             WHERE o.org_id = $1 AND EXTRACT(YEAR FROM o.order_date) = $2 AND o.status <> 'cancelled'`,
            [envelope.orgId, year],
          ),
        );
        if (!row) throw new Error("The sales summary query returned no row.");
        return {
          order_count: Number(row.order_count),
          revenue_cents: Number(row.revenue_cents),
          year,
        };
      }),
    );

    await step.do("save-awaiting-approval", observed("save-awaiting-approval", async () => {
      await requireAuthority(envelope.userId, "member");
      await save({ status: "waiting_approval", summary });
    }));

    const approval = await step.waitForEvent<ReportApprovalPayload>(
      "wait-for-approval",
      {
        type: "report-approved",
        timeout: "7 days",
      },
    );

    await step.do("publish-report", observed("publish-report", async () => {
      // Publishing is the approver's action, so their role now is what counts.
      await requireAuthority(approval.payload.approvedBy, "admin");
      await save({ status: "published", summary });
    }));

    return { reportId, status: "published", summary };
  }
}

/**
 * Save the report as running, then start it. In the other order, a fast report's
 * "waiting_approval" could be overwritten, and nobody could ever approve it.
 */
export async function startReport(
  env: Env,
  envelope: TenantEnvelope,
  reportId: string,
  year: number,
): Promise<void> {
  const key = tenantKey(envelope.orgId, "report", reportId);
  const meta: StoredReportMeta = {
    reportId,
    orgId: envelope.orgId,
    year,
    requestedBy: envelope.userId,
    status: "running",
  };
  await env.SETTINGS.put(key, JSON.stringify(meta));
  try {
    await withSpan("workflow.create", { "workflow.id": reportId, "org.id": envelope.orgId }, () =>
      env.SALES_REPORT_WORKFLOW.create({ id: reportId, params: { envelope, reportId, year } }),
    );
  } catch (error) {
    await env.SETTINGS.delete(key); // nothing is running, so don't say it is
    throw error;
  }
}

/** Where a report's Workflow is now. */
export function reportRunStatus(env: Env, reportId: string): Promise<InstanceStatus> {
  return withSpan("workflow.status", { "workflow.id": reportId }, async (add) => {
    const status = await (await env.SALES_REPORT_WORKFLOW.get(reportId)).status();
    add({ "workflow.status": status.status });
    return status;
  });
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
      inputSchema: z.strictObject({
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

      await startReport(env, envelope, reportId, year);

      return {
        content: [
          {
            type: "text",
            text: `Started sales report Workflow ${reportId} for year ${year}.`,
          },
        ],
        structuredContent: { runId: reportId, year, status: "running" },
      };
    },
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Get Sales Report Status",
      description: "Check the status and summary of a SalesReportWorkflow run.",
      inputSchema: z.strictObject({
        runId: reportIdSchema,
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

      const wfStatus = await reportRunStatus(env, runId);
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
      inputSchema: z.strictObject({
        runId: reportIdSchema,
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
      await withSpan("workflow.send_event", { "workflow.id": runId, "org.id": tenant.orgId }, () =>
        instance.sendEvent({
          type: "report-approved",
          payload: { approvedBy: tenant.userId, orgId: tenant.orgId },
        }),
      );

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
