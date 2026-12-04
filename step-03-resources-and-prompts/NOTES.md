Live `/mcp` URL: https://learn-mcp-step-03.anas-fde.workers.dev/mcp

> **Done when:** Every saved note is readable as a `note://{id}` resource (`resources/list` and `resources/read`), `summarize_notes` works via `prompts/get`, and all three MCP primitives are verified.

## Why `notifications/resources/list_changed` Only Reaches Open Streams

`handler.notify.resourcesChanged()` publishes `notifications/resources/list_changed` to clients that currently hold an open `subscriptions/listen` stream on the same handler instance. In a stateless Worker, other isolates or clients without an open listen stream won't receive the push—they simply refresh on their next `resources/list` call, which is expected in Step 03.

## Why MCP Prompts Are Rarely Used Today (vs. Skills in Step 10)

- **Who picks it:** Prompts are manually picked by the user from a slash menu; Skills over MCP (`skill://` resources in Step 10) are discovered and loaded by the model automatically when relevant.
- **When it loads:** Prompts inject a static message template upfront; Skills load on demand only when the task needs that procedure.
- **Cross-client support:** Client UIs vary widely in how they expose prompts, whereas `skill://` resources + tools work consistently across clients.

## Tool vs. Resource vs. Prompt Matrix

| Feature | Primitive | Who Controls It | Why |
| --- | --- | --- | --- |
| `create_note`, `delete_note` | Tool | Model | Mutates state in Workers KV |
| `list_notes`, `get_note` | Tool | Model | Dynamic search/filter by category or tag |
| `note://{id}` | Resource | App / User | Read-only reference context to attach to a chat |
| `summarize_notes` | Prompt | User | Repeatable summary template triggered intentionally |

## Status (prepared 2026-12-04)

- **Tests:** `npm test`: 2 passed; `tsc --noEmit` clean. Dependencies are pinned to exact versions.
- **Live:** `https://learn-mcp-step-03.anas-fde.workers.dev/mcp` (`/health` returns 200).
- **ChatGPT and resources/prompts (checklist item):** in ChatGPT the tools work (create_note, list_notes), but ChatGPT doesn't offer the `summarize_notes` prompt or the `account-note` resource in its interface; asked to run the prompt, it said the prompt "is not exposed by the currently available connectors". Prompts and resources are used from Claude (see Observed in client testing).

### Still to do by you

- [x] Connect the URL above in Claude and in ChatGPT (no auth) and save `claude.png` and `chatgpt.png` in this folder, showing a note attached as a resource and a prompt being run.
  - Screenshots added 2026-12-04: Both create a Lahore Grocers note. Claude reads it back through its `note://` resource; ChatGPT doesn't offer the `summarize_notes` prompt (see Observed in client testing).
- [ ] Commit this step in GitHub Desktop, tag `step-03-done`, push.

## Observed in client testing (2026-12-04)

- **ChatGPT:** the tools work (create_note, list_notes). ChatGPT doesn't offer the `summarize_notes` prompt or the `account-note` resource; when asked to run the prompt it replied that it "is not exposed by the currently available connectors".
- **Claude:** the tools work. Claude read the note through its `note://` URI, but the model can't run a prompt itself. Run `summarize_notes` from the **+** menu (connector, then the prompt) and attach the note resource from the same menu.
