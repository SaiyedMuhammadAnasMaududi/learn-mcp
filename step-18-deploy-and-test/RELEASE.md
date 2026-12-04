# Production Release & Cross-Client Checklist (`RELEASE.md`)

## Staging → Production Deploy

1. `npm run typecheck && npm test && npm run evals`
2. Apply D1 and Neon migrations to `step-18` branch.
3. Deploy staging: `npm run deploy:staging` and smoke-test `/health` + `/mcp`.
4. Deploy production: `npm run deploy`.
5. Rollback if needed: `npx wrangler rollback`.

## Cross-Client Verification Matrix

Fill this in after you test each client yourself (it is what `claude.png` and `chatgpt.png` show). Leave a cell as "to test" until you have seen it work.

| Client | Auth (OAuth) | Tools and confirmations | MCP Apps widgets | Skills / Tasks / Events |
| --- | --- | --- | --- | --- |
| claude.ai | Works (tested 2026-12-04); one mid-chat sign-in prompt, fixed with `error="invalid_token"` | Tools work. Confirmation forms were never shown; fixed to fall back to asking in chat: retest | Not shown on 2026-12-04; fix deployed (UI extension declared): retest | Skills read as resources; report task and `order.created` events work through the plain tools |
| Claude Desktop | to test | to test | to test | to test |
| ChatGPT (custom MCP server) | Works (tested 2026-12-04) | Tools work; confirmation through the two-call `confirmationToken` works (`remove_member`) | Render (orders table, chart, order form, dashboards) | Skills not exposed (partial support); report task and event subscription work through the plain tools |

Client support for the extensions, from the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) as read on 2026-12-04: ChatGPT lists Skills over MCP as "Partial" and Events as "Webhook" only; the Claude columns are blank for MCP Apps, Skills, Tasks and Events (the page has no legend for a blank cell). Where a client doesn't support an extension, the server's plain tools still work (for example `get_task_status` instead of the Tasks extension).
