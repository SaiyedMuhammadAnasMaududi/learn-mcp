Live `/mcp` URL: https://learn-mcp-step-05.anas-fde.workers.dev/mcp

> **Done when:** Neon branch `step-05` runs migrations `0001` and `0002`, `describe_schema`, `answer_business_question` (10 fixed parameterized queries), and `compare_designs` work in Claude and ChatGPT, and every table uses company-owned composite keys (`org_id`).

## Neon Branch & Migration Setup

```bash
cd step-05-relational-databases
npx neon@latest branches create --name step-05 --project-id fragrant-fire-02189025
# Copy the step-05 connection string into .dev.vars as DATABASE_URL=...
# and set the Cloudflare secret:
npx wrangler secret put DATABASE_URL
npm run db:migrate
```

## 1NF → 2NF → 3NF Walkthrough

1. **1NF:** `staging.flat_sales.product_names` had comma-separated products (`Cooking Oil 5L, White Sugar 2kg`). Moving line items into `order_items` gives every cell one atomic value.
2. **2NF:** In `order_items` (composite key `(org_id, order_id, product_id)`), customer and order date depend only on `order_id`, and product name depends only on `product_id`, so they live in `orders` and `products`.
3. **3NF:** Customer `city` and `email` depend on `customer_id`, not `order_id`, and category `name` depends on `category_id`, not `product_id`. Separating `customers` and `categories` removes update/insert/delete anomalies.
4. **Intentional copy on purpose:** `order_items.unit_price_cents` stays on the order line so historical invoices never change when `products.catalog_price_cents` is updated.

## ER Diagram

```mermaid
erDiagram
  customers ||--o{ orders : places
  orders ||--|{ order_items : contains
  categories ||--o{ products : classifies
  products ||--o{ order_items : referenced_by
```

## Status (prepared 2026-12-04)

- **Tests:** `npm test`: 3 passed; `tsc --noEmit` clean. Dependencies are pinned to exact versions.
- **Live:** `https://learn-mcp-step-05.anas-fde.workers.dev/mcp` (`/health` returns 200).
- Step 05 reads with the owner connection string (`DATABASE_URL` secret), as the step intends before roles and RLS arrive in step 06.

### Still to do by you

- [x] Connect the URL above in Claude and in ChatGPT (sign in with OAuth) and save `claude.png` and `chatgpt.png` in this folder, showing the model explaining your schema and answering a business question.
  - Screenshots added 2026-12-04: Both describe the 3NF schema and answer the business questions. ChatGPT's company had no data yet (seeded later), so its queries return 0 rows; Claude's screenshot predates the JSON-text fix.
- [ ] Commit this step in GitHub Desktop, tag `step-05-done`, push.

## Fixed after testing in Claude and ChatGPT (2026-12-04)

- **Claude saw only one-line summaries.** Claude passes only a tool's text to the model, while ChatGPT also reads `structuredContent`, so in Claude list tools answered "Found 5 orders" with no rows. `src/structured-text.ts` now also returns `structuredContent` as JSON text, as the MCP spec recommends, capped at 12,000 characters.
- **401 replies now say `error="invalid_token"`** in `WWW-Authenticate` when a token was sent (RFC 6750), so clients refresh the token instead of asking the user to sign in again. Refresh was tested and works, with and without `resource`.
- **Sign-up on `/sign-in`:** if creating an account ever doesn't continue the connection, the page now signs in with the same details, which does.
