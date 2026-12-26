import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { checkAuthority } from "./authority.js";
import {
  createTenantEnvelope,
  tenantObjectName,
  type TenantContext,
  type TenantEnvelope,
} from "./tenant.js";
import type { DomainEvent, EventType } from "./user-state.js";
import { envelopeSchema } from "./validation.js";

const EVENT_TYPES = ["order.created", "sales.threshold_reached"] as const;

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
  await env.SALES_EVENTS.send({
    envelope: createTenantEnvelope(tenant),
    event,
  } satisfies EventQueueMessage);
  return event;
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
    try {
      await deliverEventMessage(env, message.body);
      message.ack();
    } catch {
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
        "Choose which domain events ('order.created', 'sales.threshold_reached') you want to receive.",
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
