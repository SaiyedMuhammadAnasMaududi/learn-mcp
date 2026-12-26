import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getCompanySettings, ORDERS_DISABLED } from "./company-tools.js";
import { confirmAction, confirmationInput, quote } from "./confirm.js";
import type { TenantDbExecutor } from "./db.js";
import { createOrder, previewOrder } from "./sales.js";
import { tenantObjectName, type TenantContext } from "./tenant.js";
import { orderDate as orderDateSchema, quantity, recordId } from "./validation.js";

export function registerDraftTools(
  server: McpServer,
  env: Env,
  tenant: TenantContext,
  db: TenantDbExecutor,
): void {
  const getStub = () => {
    const name = tenantObjectName(tenant.orgId, tenant.userId);
    return env.USER_STATE.get(env.USER_STATE.idFromName(name));
  };

  server.registerTool(
    "add_to_draft",
    {
      title: "Add Item to Draft Order",
      description:
        "Add a product and quantity to your personal draft order in your UserState Durable Object.",
      inputSchema: z.strictObject({
        customerId: recordId.optional(),
        productId: recordId,
        quantity,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const stub = getStub();
      const rate = await stub.checkRateLimit();
      if (!rate.allowed) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Rate limit exceeded. Try again in ${rate.retryAfterSec} second(s).`,
            },
          ],
        };
      }
      const added = await stub.addToDraft(args);
      if (!added.ok) return { isError: true, content: [{ type: "text", text: added.error }] };
      const { draft } = added;
      return {
        content: [
          {
            type: "text",
            text: `Updated draft order (${draft.items.length} line item(s)).`,
          },
        ],
        structuredContent: { draft },
      };
    },
  );

  server.registerTool(
    "view_draft",
    {
      title: "View Draft Order",
      description: "View your current draft order.",
      inputSchema: z.strictObject({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const draft = await getStub().getDraft();
      return {
        content: [
          {
            type: "text",
            text: draft
              ? `Draft has ${draft.items.length} item(s).`
              : "No active draft order.",
          },
        ],
        structuredContent: { draft },
      };
    },
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Clear Draft Order",
      description: "Permanently discard your current draft order. The user must confirm.",
      inputSchema: z.strictObject({ ...confirmationInput }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (confirmation, ctx) => {
      const draft = await getStub().getDraft();
      if (!draft) {
        return { content: [{ type: "text", text: "There is no draft order to clear." }] };
      }
      const check = await confirmAction(ctx, env, tenant, {
        tool: "clear_draft",
        // Tied to this version of the draft: adding an item needs a new confirmation.
        args: { draftUpdatedAt: draft.updatedAt },
        summary: `This permanently discards your draft order with ${draft.items.length} line item(s).`,
        typeToConfirm: "CLEAR",
        ...confirmation,
      });
      if (!check.confirmed) return check.result;
      await getStub().clearDraft();
      return {
        content: [{ type: "text", text: "Cleared your draft order." }],
        structuredContent: { cleared: true },
      };
    },
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit Draft Order",
      description:
        "Submit your draft as a real order and clear the draft. The user must confirm.",
      inputSchema: z.strictObject({
        customerId: recordId.optional(),
        orderDate: orderDateSchema.optional(),
        ...confirmationInput,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ customerId, orderDate, ...confirmation }, ctx) => {
      const stub = getStub();
      const rate = await stub.checkRateLimit();
      if (!rate.allowed) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Rate limit exceeded. Try again in ${rate.retryAfterSec} second(s).`,
            },
          ],
        };
      }

      const draft = await stub.getDraft();
      if (!draft || draft.items.length === 0) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Your draft order is empty. Call add_to_draft first.",
            },
          ],
        };
      }

      const resolvedCustomerId = customerId ?? draft.customerId;
      if (!resolvedCustomerId) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Missing customerId. Pass customerId or set it in add_to_draft.",
            },
          ],
        };
      }

      if (!(await getCompanySettings(env.SETTINGS, tenant.orgId)).allowOrderCreation) {
        return { isError: true, content: [{ type: "text", text: ORDERS_DISABLED }] };
      }

      const order = {
        customerId: resolvedCustomerId,
        orderDate: orderDate ?? new Date().toISOString().slice(0, 10),
        items: draft.items,
      };
      const preview = await previewOrder(db, tenant.orgId, order);
      if (!preview.ok) {
        return { isError: true, content: [{ type: "text", text: preview.error }] };
      }
      const check = await confirmAction(ctx, env, tenant, {
        tool: "submit_draft",
        args: { ...order, totalCents: preview.totalCents, draftUpdatedAt: draft.updatedAt },
        summary: `This creates an order for ${quote(preview.customerName)} with ${order.items.length} product(s), total ${(preview.totalCents / 100).toFixed(2)}, dated ${order.orderDate}.`,
        typeToConfirm: "ORDER",
        ...confirmation,
      });
      if (!check.confirmed) return check.result;

      // Take the draft first, so two submits at once can't both order it.
      if (!(await stub.takeDraft(draft.updatedAt))) {
        return {
          isError: true,
          content: [{ type: "text", text: "Nothing was ordered. The draft changed or was already submitted." }],
        };
      }
      let result: Awaited<ReturnType<typeof createOrder>>;
      try {
        result = await createOrder(db, tenant.orgId, order);
      } catch (error) {
        await stub.restoreDraft(draft);
        throw error;
      }
      if (!result.ok) {
        await stub.restoreDraft(draft);
        return { isError: true, content: [{ type: "text", text: result.error }] };
      }

      return {
        content: [
          {
            type: "text",
            text: `Submitted draft as order ${result.orderId} (total ${result.totalCents} cents).`,
          },
        ],
        structuredContent: {
          orderId: result.orderId,
          totalCents: result.totalCents,
        },
      };
    },
  );
}
