import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { confirmAction, confirmationInput } from "./confirm.js";
import { WIDGET_HTML } from "./generated/widgets.js";
import type { StoredReportMeta } from "./report-workflow.js";
import {
  createTenantEnvelope,
  tenantKey,
  type TenantContext,
} from "./tenant.js";
import { reportId } from "./validation.js";

export const TASK_STATUS_URI = "ui://stockroom/task-status.html";

function mapWorkflowStatusToMcpTask(
  wfStatus: string,
): "working" | "input_required" | "completed" | "failed" | "cancelled" {
  switch (wfStatus) {
    case "complete":
      return "completed";
    case "errored":
      return "failed";
    case "terminated":
      return "cancelled";
    case "waiting":
    case "waitingForPause":
      return "input_required";
    default:
      return "working";
  }
}

export function registerTaskTools(
  server: McpServer,
  env: Env,
  tenant: TenantContext,
): void {
  registerAppResource(
    server,
    "Task Status Widget",
    TASK_STATUS_URI,
    { description: "Interactive MCP Task status and report viewer." },
    async () => ({
      contents: [
        {
          uri: TASK_STATUS_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: WIDGET_HTML.taskStatus,
        },
      ],
    }),
  );

  registerAppTool(
    server,
    "generate_sales_report",
    {
      title: "Generate Sales Report (MCP Task)",
      description:
        "Start a long-running sales report task backed by Cloudflare Workflows. If fullHistory is true, the user must confirm first.",
      inputSchema: z.strictObject({
        year: z.number().int().min(2020).max(2035).default(2026),
        fullHistory: z.boolean().default(false),
        ...confirmationInput,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: TASK_STATUS_URI } },
    },
    async ({ year, fullHistory, ...confirmation }, ctx) => {
      if (fullHistory) {
        const check = await confirmAction(ctx, env, tenant, {
          tool: "generate_sales_report",
          args: { year, fullHistory },
          summary: `This starts a long-running full sales report from ${year}.`,
          typeToConfirm: "REPORT",
          ...confirmation,
        });
        if (!check.confirmed) return check.result;
      }

      const taskId = `RPT-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const envelope = createTenantEnvelope(tenant);

      const instance = await env.SALES_REPORT_WORKFLOW.create({
        id: taskId,
        params: { envelope, reportId: taskId, year },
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
            text: `Started MCP task ${instance.id} for ${year} sales report.`,
          },
        ],
        structuredContent: {
          taskId: instance.id,
          status: "working",
          year,
        },
      };
    },
  );

  registerAppTool(
    server,
    "get_task_status",
    {
      title: "Get Task Status",
      description:
        "Poll an MCP task handle (backed by SalesReportWorkflow) after verifying tenant ownership.",
      inputSchema: z.strictObject({
        taskId: reportId,
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: TASK_STATUS_URI } },
    },
    async ({ taskId }) => {
      const meta = await env.SETTINGS.get<StoredReportMeta>(
        tenantKey(tenant.orgId, "report", taskId),
        "json",
      );
      if (!meta || meta.orgId !== tenant.orgId) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Resource not found: task "${taskId}" does not exist.`,
            },
          ],
        };
      }

      const instance = await env.SALES_REPORT_WORKFLOW.get(taskId);
      const wfStatus = await instance.status();
      // KV reads can lag by up to a minute; a finished Workflow's output is authoritative.
      const report =
        wfStatus.status === "complete" && wfStatus.output && typeof wfStatus.output === "object"
          ? { ...meta, ...(wfStatus.output as Partial<StoredReportMeta>) }
          : meta;
      const taskStatus = mapWorkflowStatusToMcpTask(wfStatus.status);

      return {
        content: [
          {
            type: "text",
            text: `Task ${taskId} status: ${taskStatus} (workflow: ${wfStatus.status}, report: ${report.status}).`,
          },
        ],
        structuredContent: {
          taskId,
          status: taskStatus,
          workflowStatus: wfStatus.status,
          report,
        },
      };
    },
  );

  server.registerTool(
    "cancel_task",
    {
      title: "Cancel Task",
      description:
        "Permanently cancel a running sales report task. Only the person who started it or an admin can. The user must confirm.",
      inputSchema: z.strictObject({
        taskId: reportId,
        ...confirmationInput,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ taskId, ...confirmation }, ctx) => {
      const meta = await env.SETTINGS.get<StoredReportMeta>(
        tenantKey(tenant.orgId, "report", taskId),
        "json",
      );
      if (!meta || meta.orgId !== tenant.orgId) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Resource not found: task "${taskId}" does not exist.`,
            },
          ],
        };
      }

      if (tenant.role === "member" && meta.requestedBy !== tenant.userId) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "403 Forbidden: only the person who started this report or an admin can cancel it.",
            },
          ],
        };
      }

      const instance = await env.SALES_REPORT_WORKFLOW.get(taskId);
      const { status } = await instance.status();
      if (["complete", "errored", "terminated"].includes(status)) {
        return {
          isError: true,
          content: [{ type: "text", text: `Task ${taskId} has already finished (${status}).` }],
        };
      }
      const check = await confirmAction(ctx, env, tenant, {
        tool: "cancel_task",
        args: { taskId },
        summary: `This permanently cancels report ${taskId} for ${meta.year}. It can't be resumed.`,
        typeToConfirm: taskId,
        ...confirmation,
      });
      if (!check.confirmed) return check.result;
      await instance.terminate();
      await env.SETTINGS.put(
        tenantKey(tenant.orgId, "report", taskId),
        JSON.stringify({ ...meta, status: "cancelled" }),
      );

      return {
        content: [{ type: "text", text: `Cancelled task ${taskId}.` }],
        structuredContent: { taskId, status: "cancelled" },
      };
    },
  );
}
