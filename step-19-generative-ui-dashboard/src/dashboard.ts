import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantDbExecutor } from "./db.js";
import { WIDGET_HTML } from "./generated/widgets.js";
import { getSalesSummary, listOrders } from "./sales.js";
import { tenantObjectName, type TenantContext } from "./tenant.js";

export const SALES_DASHBOARD_URI = "ui://stockroom/sales-dashboard.html";

export function registerDashboardTools(
  server: McpServer,
  env: Env,
  tenant: TenantContext,
  db: TenantDbExecutor,
): void {
  registerAppResource(
    server,
    "Sales Dashboard Widget",
    SALES_DASHBOARD_URI,
    {
      description:
        "Intent-driven composable sales dashboard combining KPIs, recent orders, and draft state.",
    },
    async () => ({
      contents: [
        {
          uri: SALES_DASHBOARD_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: WIDGET_HTML.salesDashboard,
        },
      ],
    }),
  );

  registerAppTool(
    server,
    "get_sales_dashboard",
    {
      title: "Get Sales Dashboard",
      description:
        "Compose an intent-driven sales dashboard for your active company combining Neon sales KPIs, recent orders, and your current draft order.",
      inputSchema: z.object({
        focus: z
          .enum(["overview", "revenue", "operations"])
          .default("overview"),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: SALES_DASHBOARD_URI } },
    },
    async ({ focus }) => {
      const [{ orders }, summaryRows, draft] = await Promise.all([
        listOrders(db, tenant.orgId, { limit: 5 }).catch(() => ({
          orders: [],
          nextCursor: null,
        })),
        getSalesSummary(db, tenant.orgId, "month").catch(() => []),
        env.USER_STATE.get(
          env.USER_STATE.idFromName(
            tenantObjectName(tenant.orgId, tenant.userId),
          ),
        ).getDraft(),
      ]);

      const revenueCents = summaryRows.reduce(
        (acc, r) => acc + Number(r.revenue_cents ?? 0),
        0,
      );
      const totalOrders = summaryRows.reduce(
        (acc, r) => acc + Number(r.order_count ?? 0),
        0,
      );

      const data = {
        focus,
        kpis: {
          totalOrders,
          revenueCents,
          draftItems: draft?.items.length ?? 0,
        },
        recentOrders: orders,
      };

      return {
        content: [
          {
            type: "text",
            text: `Sales dashboard (${focus}): ${totalOrders} orders, ${(revenueCents / 100).toFixed(2)} revenue, ${data.kpis.draftItems} draft item(s).`,
          },
        ],
        structuredContent: data,
      };
    },
  );
}
