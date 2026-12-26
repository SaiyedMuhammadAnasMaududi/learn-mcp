import { DurableObject } from "cloudflare:workers";
import { MAX_QUANTITY } from "./validation.js";

export interface DraftItem {
  productId: string;
  quantity: number;
}

export interface DraftOrder {
  customerId?: string;
  items: DraftItem[];
  updatedAt: string;
}

export type EventType = "order.created" | "sales.threshold_reached";

export interface DomainEvent {
  id: string;
  type: EventType;
  orgId: string;
  createdAt: string;
  payload: Record<string, string | number>;
}

interface RateLimitState {
  windowStartMs: number;
  count: number;
}

const MAX_DRAFT_ITEMS = 50;
const DRAFT_KEY = "draft_order";
const RATE_KEY = "rate_limit";
const CONFIRMATIONS_KEY = "used_confirmations";
const SUBS_KEY = "event_subscriptions";
const EVENTS_KEY = "recent_events";
const ONE_DAY_MS = 86_400_000;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_WRITES = 20;

export class UserState extends DurableObject<Env> {
  async checkRateLimit(limit = RATE_MAX_WRITES): Promise<{
    allowed: boolean;
    remaining: number;
    retryAfterSec: number;
  }> {
    const now = Date.now();
    const current = await this.ctx.storage.get<RateLimitState>(RATE_KEY);

    if (!current || now - current.windowStartMs >= RATE_WINDOW_MS) {
      await this.ctx.storage.put(RATE_KEY, { windowStartMs: now, count: 1 });
      return { allowed: true, remaining: limit - 1, retryAfterSec: 0 };
    }

    if (current.count >= limit) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((current.windowStartMs + RATE_WINDOW_MS - now) / 1000),
      );
      return { allowed: false, remaining: 0, retryAfterSec };
    }

    const next = { windowStartMs: current.windowStartMs, count: current.count + 1 };
    await this.ctx.storage.put(RATE_KEY, next);
    return { allowed: true, remaining: limit - next.count, retryAfterSec: 0 };
  }

  /** Record a confirmation as used. Returns false if it already was. */
  async useConfirmation(id: string, ttlSeconds: number): Promise<boolean> {
    const now = Date.now();
    const used = (await this.ctx.storage.get<Record<string, number>>(CONFIRMATIONS_KEY)) ?? {};
    if (used[id]) return false;
    // Kept a little longer than the confirmation itself, then dropped.
    const live = Object.fromEntries(Object.entries(used).filter(([, until]) => until > now));
    live[id] = now + (ttlSeconds + 60) * 1000;
    await this.ctx.storage.put(CONFIRMATIONS_KEY, live);
    return true;
  }

  async getDraft(): Promise<DraftOrder | null> {
    return (await this.ctx.storage.get<DraftOrder>(DRAFT_KEY)) ?? null;
  }

  async addToDraft(input: {
    customerId?: string;
    productId: string;
    quantity: number;
  }): Promise<{ ok: true; draft: DraftOrder } | { ok: false; error: string }> {
    const existing = (await this.getDraft()) ?? {
      items: [],
      updatedAt: new Date().toISOString(),
    };

    const customerId = input.customerId ?? existing.customerId;
    const items = [...existing.items];
    const idx = items.findIndex((i) => i.productId === input.productId);
    if (idx >= 0) {
      items[idx] = {
        productId: input.productId,
        quantity: items[idx].quantity + input.quantity,
      };
    } else {
      items.push({ productId: input.productId, quantity: input.quantity });
    }

    if (items.length > MAX_DRAFT_ITEMS) {
      return { ok: false, error: `A draft can hold up to ${MAX_DRAFT_ITEMS} products.` };
    }
    if (items.some((item) => item.quantity > MAX_QUANTITY)) {
      return { ok: false, error: `An order can hold up to ${MAX_QUANTITY} of one product.` };
    }

    const next: DraftOrder = {
      customerId,
      items,
      updatedAt: new Date().toISOString(),
    };
    await this.ctx.storage.put(DRAFT_KEY, next);
    await this.ctx.storage.setAlarm(Date.now() + ONE_DAY_MS);
    return { ok: true, draft: next };
  }

  /** Remove the draft if it is still this version. Only one caller can succeed. */
  async takeDraft(updatedAt: string): Promise<boolean> {
    const draft = await this.getDraft();
    if (draft?.updatedAt !== updatedAt) return false;
    await this.clearDraft();
    return true;
  }

  /** Put a taken draft back after a failed order, unless a new one was started. */
  async restoreDraft(draft: DraftOrder): Promise<void> {
    if (await this.getDraft()) return;
    await this.ctx.storage.put(DRAFT_KEY, draft);
    await this.ctx.storage.setAlarm(Date.now() + ONE_DAY_MS);
  }

  async clearDraft(): Promise<void> {
    await this.ctx.storage.delete(DRAFT_KEY);
    await this.ctx.storage.deleteAlarm();
  }

  async setSubscriptions(types: EventType[]): Promise<EventType[]> {
    const unique = [...new Set(types)];
    await this.ctx.storage.put(SUBS_KEY, unique);
    return unique;
  }

  async getSubscriptions(): Promise<EventType[]> {
    return (await this.ctx.storage.get<EventType[]>(SUBS_KEY)) ?? [
      "order.created",
      "sales.threshold_reached",
    ];
  }

  async recordEvent(event: DomainEvent): Promise<{ deduplicated: boolean }> {
    const subs = await this.getSubscriptions();
    if (!subs.includes(event.type)) {
      return { deduplicated: false };
    }
    const events = (await this.ctx.storage.get<DomainEvent[]>(EVENTS_KEY)) ?? [];
    if (events.some((e) => e.id === event.id)) {
      return { deduplicated: true };
    }
    const updated = [event, ...events].slice(0, 50);
    await this.ctx.storage.put(EVENTS_KEY, updated);
    return { deduplicated: false };
  }

  async getRecentEvents(): Promise<DomainEvent[]> {
    return (await this.ctx.storage.get<DomainEvent[]>(EVENTS_KEY)) ?? [];
  }

  async alarm(): Promise<void> {
    const draft = await this.getDraft();
    if (!draft) return;
    const age = Date.now() - new Date(draft.updatedAt).getTime();
    if (age >= ONE_DAY_MS) {
      await this.ctx.storage.delete(DRAFT_KEY);
    }
  }
}
