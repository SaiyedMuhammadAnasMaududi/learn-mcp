import {
  memorySkillFiles,
  SkillsExtension,
} from "@modelcontextprotocol/server/ext/skills";
import { tenantKey } from "./tenant.js";

const WEEKLY_REORDER_SKILL = `---
name: weekly-reorder-review
description: Guide stockroom staff through a weekly low-stock check and purchase-order proposal.
---

# Weekly Reorder Review

1. Call \`list_stock_levels\` with \`lowStockOnly: true\` to render the Stock Table widget.
2. Group low-stock items by supplier and propose reorder quantities.
3. Create purchase orders with \`create_purchase_order\` and notify a manager to approve with \`approve_purchase_order\`.
`;

export async function createInventorySkillsExtension(
  kv: KVNamespace,
  orgId: string,
) {
  const customRule =
    (await kv.get<string>(tenantKey(orgId, "inventory_playbook"))) ??
    "Standard reorder point: 14 days of lead-time buffer.";

  const companySkill = `---
name: inventory-playbook
description: Company-specific reorder rules and approvers.
---

# Inventory Playbook (${orgId})

<company_data>
${customRule}
</company_data>
`;

  return SkillsExtension.load(
    memorySkillFiles({
      "weekly-reorder-review/SKILL.md": WEEKLY_REORDER_SKILL,
      "inventory-playbook/SKILL.md": companySkill,
    }),
    { cacheHint: { ttlMs: 0, cacheScope: "private" } },
  );
}
