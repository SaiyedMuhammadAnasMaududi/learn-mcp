Live `/mcp` URL: https://learn-mcp-step-01.anas-fde.workers.dev/mcp

> **Done when:** `greet` and `get_time` are deployed on Cloudflare Workers (`learn-mcp-step-01`), pass all local Vitest Workers runtime checks, and respond to tool calls from both Claude and ChatGPT.

## How to run, test, and deploy

```bash
cd step-01-hello-world
npm install
npm run typecheck   # runs wrangler types && tsc (TypeScript 7, noEmit)
npm test            # runs Vitest in the Cloudflare Workers runtime
npm run dev         # starts local Worker at http://localhost:8787/mcp
npm run deploy      # deploys to Cloudflare Workers (after `npx wrangler login`)
```

## Why `McpServer` is created inside the factory (not at module level)

`createMcpHandler(createServer, { route: "/mcp" })` is created once at module level, while `createServer()` builds a fresh `McpServer` and registers `greet` and `get_time` on every incoming `/mcp` request.

If `McpServer` were created once at module level and shared across requests:
- Transport/request bindings and per-request context (`_meta`, auth context in later steps, abort signals) could collide or overwrite each other under concurrent requests.
- Any per-server state or response routing could leak between callers or isolates.
- It would violate the stateless MCP `2026-07-28` model, where any Worker isolate can handle any request independently.

## Verification notes

- `npm run typecheck` passed (`wrangler types && tsc`).
- `npm test` passed (`3/3` tests in `test/index.test.ts`, including 20 concurrent `tools/call` requests to `greet`).
- Next: deploy with `npx wrangler login` and `npm run deploy`, test in Claude and ChatGPT, replace the placeholder URL at the top of this file with your live URL, add `claude.png` and `chatgpt.png`, then commit and tag `step-01-done` in GitHub Desktop.

## Status (prepared 2026-12-04)

- **Tests:** `npm test`: 3 passed; `tsc --noEmit` clean. Dependencies are pinned to exact versions.
- **Live:** `https://learn-mcp-step-01.anas-fde.workers.dev/mcp` (`/health` returns 200).

### Still to do by you

- [x] Connect the URL above in Claude and in ChatGPT (no auth) and save `claude.png` and `chatgpt.png` in this folder, showing the model calling `greet`.
  - Screenshots added 2026-12-04: Claude and ChatGPT both call `greet` and `get_time` (Asia/Karachi).
- [ ] Commit this step in GitHub Desktop, tag `step-01-done`, push.
