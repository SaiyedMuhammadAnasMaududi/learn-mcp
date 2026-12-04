import { DurableObject } from "cloudflare:workers";

export interface PoDraftItem {
  productId: string;
  quantity: number;
}

export interface PoDraft {
  supplierId?: string;
  items: PoDraftItem[];
  updatedAt: string;
}

export class InventoryDraftState extends DurableObject<Env> {
  async getDraft(): Promise<PoDraft | null> {
    return (await this.ctx.storage.get<PoDraft>("po_draft")) ?? null;
  }

  async addItem(supplierId: string, item: PoDraftItem): Promise<PoDraft> {
    const existing = (await this.getDraft()) ?? {
      supplierId,
      items: [],
      updatedAt: new Date().toISOString(),
    };
    const items = [...existing.items, item];
    const next: PoDraft = {
      supplierId: supplierId || existing.supplierId,
      items,
      updatedAt: new Date().toISOString(),
    };
    await this.ctx.storage.put("po_draft", next);
    return next;
  }

  async clearDraft(): Promise<void> {
    await this.ctx.storage.delete("po_draft");
  }
}
