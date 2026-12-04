import { DurableObject } from "cloudflare:workers";

export interface DraftItem {
  productId: string;
  quantity: number;
}

export interface DraftOrder {
  customerId?: string;
  items: DraftItem[];
  updatedAt: string;
}

interface RateLimitState {
  windowStartMs: number;
  count: number;
}

const DRAFT_KEY = "draft_order";
const RATE_KEY = "rate_limit";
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

  async getDraft(): Promise<DraftOrder | null> {
    return (await this.ctx.storage.get<DraftOrder>(DRAFT_KEY)) ?? null;
  }

  async addToDraft(input: {
    customerId?: string;
    productId: string;
    quantity: number;
  }): Promise<DraftOrder> {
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

    const next: DraftOrder = {
      customerId,
      items,
      updatedAt: new Date().toISOString(),
    };
    await this.ctx.storage.put(DRAFT_KEY, next);
    await this.ctx.storage.setAlarm(Date.now() + ONE_DAY_MS);
    return next;
  }

  async clearDraft(): Promise<void> {
    await this.ctx.storage.delete(DRAFT_KEY);
    await this.ctx.storage.deleteAlarm();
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
