import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { checkAuthority } from "./authority.js";
import { errorType, logEvent, withSpan } from "./telemetry.js";
import {
  createTenantEnvelope,
  tenantObjectName,
  type TenantContext,
  type TenantEnvelope,
} from "./tenant.js";
import type { DomainEvent, EventType } from "./user-state.js";
import { envelopeSchema } from "./validation.js";

const EVENT_TYPES = ["order.created"] as const;

const eventMessageSchema = z.object({
  envelope: envelopeSchema,
  event: z.object({
    id: z.string().min(1).max(64),
    type: z.enum(EVENT_TYPES),
    orgId: z.string().min(1).max(128),
    createdAt: z.string().max(40),
    payload: z.record(z.string().max(40), z.union([z.string().max(200), z.number()])),
  }),
});

export interface EventQueueMessage {
  envelope: TenantEnvelope;
  event: DomainEvent;
}

export async function emitDomainEvent(
  env: Env,
  tenant: TenantContext,
  type: EventType,
  payload: Record<string, string | number>,
): Promise<DomainEvent> {
  const event: DomainEvent = {
    id: crypto.randomUUID(),
    type,
    orgId: tenant.orgId,
    createdAt: new Date().toISOString(),
    payload,
  };
  const message: EventQueueMessage = { envelope: createTenantEnvelope(tenant), event };
  await withSpan("queue.send", { "queue.name": "sales-events", "org.id": tenant.orgId }, () =>
    env.SALES_EVENTS.send(message),
  );
  return event;
}

/** Tell the user about an order that was just saved. */
export async function announceOrder(
  env: Env,
  tenant: TenantContext,
  order: { orderId: string; totalCents: number },
): Promise<void> {
  try {
    await emitDomainEvent(env, tenant, "order.created", {
      orderId: order.orderId,
      totalCents: order.totalCents,
    });
  } catch (error) {
    // The order exists. Reporting a failure here would invite a duplicate.
    logEvent("error", "event_not_queued", {
      requestId: tenant.requestId, orgId: tenant.orgId, orderId: order.orderId, errorType: errorType(error),
    });
  }
}

export async function deliverEventMessage(
  env: Env,
  msg: EventQueueMessage,
): Promise<{ delivered: boolean; deduplicated: boolean }> {
  // Queue messages are input too: drop anything malformed or for another company.
  if (!eventMessageSchema.safeParse(msg).success || msg.event.orgId !== msg.envelope.orgId) {
    return { delivered: false, deduplicated: false };
  }
  const auth = await checkAuthority(env, msg.envelope, "member");
  if (!auth.authorized) {
    return { delivered: false, deduplicated: false };
  }
  const stub = env.USER_STATE.get(
    env.USER_STATE.idFromName(
      tenantObjectName(msg.envelope.orgId, msg.envelope.userId),
    ),
  );
  const res = await stub.recordEvent(msg.event);
  return { delivered: true, deduplicated: res.deduplicated };
}

export async function handleEventQueue(
  batch: MessageBatch<EventQueueMessage>,
  env: Env,
): Promise<void> {
  for (const message of batch.messages) {
    const { envelope, event } = message.body ?? {};
    const about = { requestId: envelope?.requestId, orgId: envelope?.orgId, eventId: event?.id, attempt: message.attempts };
    try {
      const sent = await withSpan("queue.process", { "queue.name": "sales-events", "org.id": envelope?.orgId }, () =>
        deliverEventMessage(env, message.body),
      );
      logEvent("log", "event_delivery", { ...about, ...sent });
      message.ack();
    } catch (error) {
      logEvent("error", "event_delivery_failed", { ...about, errorType: errorType(error) });
      message.retry(); // one failing message must not hold back the others
    }
  }
}

export function registerEventTools(
  server: McpServer,
  env: Env,
  tenant: TenantContext,
): void {
  const getStub = () =>
    env.USER_STATE.get(
      env.USER_STATE.idFromName(tenantObjectName(tenant.orgId, tenant.userId)),
    );

  server.registerTool(
    "subscribe_events",
    {
      title: "Subscribe to Sales Events",
      description:
        "Choose which events you want to receive. 'order.created' is sent when you create an order or submit a draft; pass an empty list to turn events off. Bulk imports don't send events: use get_import_status.",
      inputSchema: z.strictObject({
        types: z.array(z.enum(EVENT_TYPES)).max(EVENT_TYPES.length),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ types }) => {
      const saved = await getStub().setSubscriptions(types);
      return {
        content: [
          {
            type: "text",
            text: `Subscribed to: ${saved.join(", ") || "none"}.`,
          },
        ],
        structuredContent: { subscriptions: saved },
      };
    },
  );

  server.registerTool(
    "list_recent_events",
    {
      title: "List Recent Events",
      description:
        "List recent deduplicated domain events for your user and company (fallback for clients without Events push).",
      inputSchema: z.strictObject({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const events = await getStub().getRecentEvents();
      return {
        content: [
          { type: "text", text: `Found ${events.length} recent event(s).` },
        ],
        structuredContent: { events },
      };
    },
  );
}
