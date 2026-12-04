import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { WIDGET_HTML } from "./generated/widgets.js";
import { confirmDestructive, confirmationTokenField } from "./security.js";
import type { StoredReportMeta } from "./report-workflow.js";
import {
  createTenantEnvelope,
  tenantKey,
  type TenantContext,
} from "./tenant.js";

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
        "Start a long-running sales report task backed by Cloudflare Workflows. If fullHistory is true, requests confirmation via elicitation first.",
      inputSchema: z.object({
        year: z.number().int().min(2020).max(2035).default(2026),
        fullHistory: z.boolean().default(false),
        confirmationToken: confirmationTokenField,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: TASK_STATUS_URI } },
    },
    async (args, ctx) => {
      const { year, fullHistory } = args;
      if (fullHistory) {
        // A full-history report is costly, so the user confirms it first.
        const confirmation = await confirmDestructive({
          ctx,
          tenant,
          tool: "generate_sales_report",
          args,
          message: `Generate a full multi-year sales report starting from ${year}? It can take several minutes.`,
          secret: env.BETTER_AUTH_SECRET,
        });
        if (!confirmation.confirmed) return confirmation.result;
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
      inputSchema: z.object({
        taskId: z.string().trim().min(1).max(64),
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
        "Cancel a running sales report task and terminate its Workflow instance. Asks the user to confirm first.",
      inputSchema: z.object({
        taskId: z.string().trim().min(1).max(64),
        confirmationToken: confirmationTokenField,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args, ctx) => {
      const { taskId } = args;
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

      const confirmation = await confirmDestructive({
        ctx,
        tenant,
        tool: "cancel_task",
        args,
        message: `Cancel sales report task ${taskId}? Work done so far is discarded.`,
        secret: env.BETTER_AUTH_SECRET,
      });
      if (!confirmation.confirmed) return confirmation.result;

      const instance = await env.SALES_REPORT_WORKFLOW.get(taskId);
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
