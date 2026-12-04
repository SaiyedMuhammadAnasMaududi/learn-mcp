Live `/mcp` URL: https://learn-mcp-step-08.anas-fde.workers.dev/mcp

> **Done when:** `0004_pgvector_policies.sql` enables `vector(1024)` + HNSW + forced RLS on `policy_documents` and `policy_passages`, `bge-m3` embeds passages via `env.AI`, `search_sales_policy` cites or abstains, and `npm run eval:retrieval` passes 12/12.

## Commands

```bash
cd step-08-semantic-search-pgvector
npm run typecheck
npm test
npm run eval:retrieval
```

## Status (prepared 2026-12-04)

- **Tests:** `npm test`: 6 passed; `tsc --noEmit` clean. Dependencies are pinned to exact versions.
- **Live:** `https://learn-mcp-step-08.anas-fde.workers.dev/mcp` (`/health` returns 200).
- **Retrieval eval (checklist item):** `npm run eval:retrieval`: 12/12 cases pass. Found in the top three: 10 of 10 answerable questions. Correct abstentions: 2 of 2. Threshold: 0.45 cosine similarity. CI uses the deterministic test embedder, so these numbers test the ranking and abstain logic; the live server uses `bge-m3` on Workers AI.

### Still to do by you

- [x] Connect the URL above in Claude and in ChatGPT (sign in with OAuth) and save `claude.png` and `chatgpt.png` in this folder, showing a cited policy answer and an abstention.
  - Screenshots added 2026-12-04: Both add the "Discount Policy" document. Claude finds the 10% rule and abstains on the parking question; ChatGPT shows line-level citations and the abstention.
- [ ] Record the project defence (up to five minutes) and paste its link here: **Defence video:** (link)
- [ ] Commit this step in GitHub Desktop, tag `step-08-done`, push.

## Fixed after testing in Claude and ChatGPT (2026-12-04)

- **Claude saw only one-line summaries.** Claude passes only a tool's text to the model, while ChatGPT also reads `structuredContent`, so in Claude list tools answered "Found 5 orders" with no rows. `src/structured-text.ts` now also returns `structuredContent` as JSON text, as the MCP spec recommends, capped at 12,000 characters.
- **401 replies now say `error="invalid_token"`** in `WWW-Authenticate` when a token was sent (RFC 6750), so clients refresh the token instead of asking the user to sign in again. Refresh was tested and works, with and without `resource`.
- **Sign-up on `/sign-in`:** if creating an account ever doesn't continue the connection, the page now signs in with the same details, which does.
