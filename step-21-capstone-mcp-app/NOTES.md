Live `/mcp` URL: https://learn-mcp-step-21.anas-fde.workers.dev/mcp

> **Done when:** **Stockroom Inventory** (`learn-mcp-step-21`) implements all Core requirements + 2 chosen Extras (`Skills over MCP` and `InventoryDraftState` Durable Object), passes all tests, and includes the entrepreneurial go-to-market plan below.

## Core & Extras Decisions

- **Core:** Remote Streamable HTTP Worker (`learn-mcp-step-21`), Better Auth + D1 `organization` plugin, 3NF Neon schema (`0001_inventory_3nf_rls.sql`) with forced RLS, React MCP Apps (`stock-table`, `reorder-form`), security hardening, and OpenTelemetry-style tracing.
- **Extra 1 — Skills over MCP:** `weekly-reorder-review` (shared) + `inventory-playbook` (per-company) keep reorder procedures versioned beside the tools without bloating tool descriptions.
- **Extra 2 — Durable Objects (`InventoryDraftState`):** Multi-turn PO drafts require strong per-user consistency that KV's eventual consistency cannot guarantee.
- **Omitted Extras:** Queues/Workflows/Events/pgvector are omitted in v1 to keep initial hosting within Cloudflare/Neon free tiers while focusing on weekly stock checks and PO approvals.

## Entrepreneurial Plan (*Sell the work, not the software*)

- **Service to sell first:** Weekly AI-assisted Inventory Replenishment & Supplier Reorder Review (producing approved POs and low-stock exception reports).
- **Target customer:** Small and mid-sized wholesale food distributors (5–50 employees) managing 200–2,000 SKUs.
- **Pricing:** **$250/month per warehouse** for weekly automated stock reviews + manager-approved POs (or **$25 per approved replenishment batch**).

## Architecture

```text
Claude / ChatGPT ──OAuth 2.1──▶ Worker learn-mcp-step-21 (/mcp, Streamable HTTP, stateless createMcpHandler)
                                  │  resolveTenantContext: token → user, company, role (D1, re-checked every request)
                                  ├─ D1 learn-mcp-auth ........ Better Auth users, organizations, members, tokens
                                  ├─ Hyperdrive → Neon capstone  as stockroom_app (no BYPASSRLS)
                                  │     suppliers, inventory_products, stock_movements,
                                  │     purchase_orders, purchase_order_items (3NF, FORCE RLS on org_id)
                                  ├─ Durable Object InventoryDraftState  org:<orgId>:user:<userId> (PO drafts)
                                  ├─ KV SETTINGS ............... per-company skills and playbook
                                  └─ ui:// widgets (React): stock table, reorder form, PO card, KPI dashboard
```

**Tools (13):** read: `list_stock_levels`, `list_suppliers`, `get_purchase_order`, `get_inventory_dashboard`, `open_reorder_form`, `view_po_draft`; write: `record_stock_movement`, `create_purchase_order`, `approve_purchase_order` (managers, confirmed), `receive_purchase_order`, `add_po_draft_item`, `submit_po_draft`; destructive: `clear_po_draft` (confirmed). Skills: `weekly-reorder-review` (shared) and `inventory-playbook` (per company).

**Screens chosen from intent:** "what's running low?" → stock table; "how is inventory doing?" → KPI dashboard; "show PO-…" → PO card; "I want to reorder" → reorder form.

## Evaluation results

- `npm test`: 10 of 10 passing, including the cross-tenant checks (every query in the caller's tenant transaction; no company or user ID in any tool input; wrong-company token gets 401; drafts isolated per user and company), the injection test, sealed-confirmation tests, and the stock and receiving rules.
- Live RLS check on the capstone branch as `stockroom_app` (`npm run db:rls-check`, 2026-12-04): 14 of 14 passing.
- Tool and screen choice: `evals/tool-selection.json` has 17 prompts with the expected tool and widget. **(you)** run it live (`npm run evals` with `MCP_SERVER_URL` and `MCP_AUTH_TOKEN`) and paste the score and the results file name here.

## Setup steps

1. `npm install`, then `npm test`.
2. Neon: on the `capstone` branch, `DATABASE_URL=<owner URL> npm run db:migrate` (applies `0001` and `0002`), then set a password for `stockroom_app` and point Hyperdrive `learn-mcp-capstone-hd` at it as that role (already done for this deployment).
3. Secrets: `npx wrangler secret put BETTER_AUTH_SECRET` (already set).
4. Deploy: `npm run deploy` (staging: `npm run deploy:staging`).
5. Connect `https://learn-mcp-step-21.anas-fde.workers.dev/mcp` in Claude or ChatGPT and sign in once.
6. Find your company ID: `npx wrangler d1 execute learn-mcp-auth --remote --command "SELECT id, name FROM organization"`, then load demo data: `DATABASE_URL=<owner URL> ORG_ID=<id> npm run db:seed`.

## Demo script (about three minutes)

1. "What's running low?" → stock table; rice, oil and chilli are red.
2. "How is our inventory doing?" → KPI dashboard (SKUs, low stock, stock value, open POs).
3. "Add 40 bags of prod-rice from sup-1 to my PO draft", then "and 30 prod-oil too", then "Submit my draft" → a clear error: prod-oil isn't supplied by sup-1, one PO per supplier. "Clear my draft" → confirmation → cleared. "Add 40 prod-rice and 20 prod-flour from sup-1 to my draft, then submit it" → PO created, pending approval.
4. As a staff member, "Approve it" → refused (managers only). As the manager, "Approve it" → confirmation appears → approved.
5. "Show me that PO" → PO card with lines and total.
6. "The delivery arrived" → received; "what's running low?" → rice no longer red.
7. Close on price: $250 per warehouse per month for the weekly replenishment review.

## Status (prepared 2026-12-04)

- **Tests:** `npm test`: 10 passed; `tsc --noEmit` clean. Dependencies are pinned to exact versions.
- **Live:** `https://learn-mcp-step-21.anas-fde.workers.dev/mcp` (`/health` returns 200).

### Still to do by you

- [x] Connect the URL above in Claude and in ChatGPT (sign in with OAuth) and save `claude.png` and `chatgpt.png` in this folder, showing at least three different screens chosen from intent.
  - Screenshots added 2026-12-04: Claude lists low stock, opens the reorder form, adds 25 × prod-rice from sup-1, shows the inventory dashboard and submits PO-E16C2122. ChatGPT renders the stock table and reorder form widgets.
- [ ] Record the project defence (up to ten minutes) and paste its link here: **Defence video:** (link)
- [ ] Record the demo video (up to three minutes) and paste its link here: **Demo video:** (link)
- [ ] Fill in the **(you)** lines in `CLIENT.md`.
- [ ] Commit this step in GitHub Desktop, tag `step-21-done`, push.

## Fixed after testing in Claude and ChatGPT (2026-12-04)

- **Claude saw only one-line summaries.** Claude passes only a tool's text to the model, while ChatGPT also reads `structuredContent`, so in Claude list tools answered "Found 5 orders" with no rows. `src/structured-text.ts` now also returns `structuredContent` as JSON text, as the MCP spec recommends, capped at 12,000 characters.
- **401 replies now say `error="invalid_token"`** in `WWW-Authenticate` when a token was sent (RFC 6750), so clients refresh the token instead of asking the user to sign in again. Refresh was tested and works, with and without `resource`.
- **Sign-up on `/sign-in`:** if creating an account ever doesn't continue the connection, the page now signs in with the same details, which does.
- **Widgets in Claude.** The server now declares the MCP Apps extension (`io.modelcontextprotocol/ui`) in its capabilities. Widget bundles are built in production mode with English-only zod, about 630 KB each instead of 890 KB.
- **Confirmations in Claude.** Claude says it supports elicitation but answered `cancel` without showing a form, so every confirmation was cancelled. Now only an explicit decline cancels. Otherwise the server falls back to the two-call `confirmationToken`, and the model asks the user in chat.
