Live `/mcp` URL: https://learn-mcp-step-20.anas-fde.workers.dev/mcp

> **Done when:** `0007_billing_plans.sql` is applied, `CompanyUsage` Durable Object enforces per-company monthly limits, `get_my_plan` + `/webhooks/stripe` work in Stripe test mode, `DISTRIBUTION.md` is complete, and all tests pass.

## Status (prepared 2026-12-04)

- **Tests:** `npm test`: 35 passed; `tsc --noEmit` clean. Dependencies are pinned to exact versions.
- **Live:** `https://learn-mcp-step-20.anas-fde.workers.dev/mcp` (`/health` returns 200).
- **Rebuilt in review:** `upgrade_plan` creates a real Stripe Checkout Session (test keys only; live keys refused) and opens it through URL-mode elicitation, with a link fallback. The webhook checks a 5-minute replay window, compares in constant time, handles duplicate and out-of-order events (`0008_subscription_event_order.sql`), and stores the plan in Neon `company_subscriptions` (KV keeps a cache). Over the limit, tool calls get a clear error but `get_my_plan` and `upgrade_plan` still work. `DISTRIBUTION.md` now has the full checklist and submission pack.
- **Stripe (optional):** without a Stripe key the server runs normally: usage is metered, limits are enforced, and `upgrade_plan` replies that online payment is not set up yet (tested). To turn real test-mode checkout on later, in your Stripe **test** dashboard: (1) `npx wrangler secret put STRIPE_SECRET_KEY` (an `sk_test_...` key); (2) add a webhook endpoint `https://learn-mcp-step-20.anas-fde.workers.dev/webhooks/stripe` for `checkout.session.completed`, `customer.subscription.updated` and `customer.subscription.deleted`; (3) `npx wrangler secret put STRIPE_WEBHOOK_SECRET` with its `whsec_...`. Pay with card `4242 4242 4242 4242`.

### Still to do by you

- [x] Connect the URL above in Claude and in ChatGPT (sign in with OAuth) and save `claude.png` and `chatgpt.png` in this folder, showing a usage limit being reached and of get_my_plan after a test-mode upgrade.
  - Screenshots added 2026-12-04: in both Claude and ChatGPT, `get_my_plan` shows the Free plan (0 of 100 calls this month), and `upgrade_plan` to Pro answers that online payment isn't set up (`checkoutAvailable: false`), so nothing is charged; Stripe is optional. ChatGPT also lists the Pro ($49, 5,000 calls) and Team ($149, 25,000 calls) plans.
  - The "limit reached" case isn't in these screenshots (the Free plan allows 100 calls a month). It's covered by the automated tests in `tests/billing.test.ts`, which reach the limit and check the refusal message.
- [ ] Commit this step in GitHub Desktop, tag `step-20-done`, push.

## Fixed after testing in Claude and ChatGPT (2026-12-04)

- **Claude saw only one-line summaries.** Claude passes only a tool's text to the model, while ChatGPT also reads `structuredContent`, so in Claude list tools answered "Found 5 orders" with no rows. `src/structured-text.ts` now also returns `structuredContent` as JSON text, as the MCP spec recommends, capped at 12,000 characters.
- **401 replies now say `error="invalid_token"`** in `WWW-Authenticate` when a token was sent (RFC 6750), so clients refresh the token instead of asking the user to sign in again. Refresh was tested and works, with and without `resource`.
- **Sign-up on `/sign-in`:** if creating an account ever doesn't continue the connection, the page now signs in with the same details, which does.
- **Widgets in Claude.** The server now declares the MCP Apps extension (`io.modelcontextprotocol/ui`) in its capabilities. Widget bundles are built in production mode with English-only zod, about 630 KB each instead of 890 KB.
- **Import status.** An import now ends as `completed` (or `failed` if no row succeeded) instead of staying `queued` or `processing`. `get_import_status` lists each failed row's reason and the failed count.
- **Report status after approval.** The report status lives in Workers KV, where reads can be up to a minute stale, so a check right after approval showed `waiting_approval`. Once the Workflow is complete, its output is used instead.
- **Confirmations in Claude.** Claude says it supports elicitation but answered `cancel` without showing a form, so every confirmation was cancelled. Now only an explicit decline cancels. Otherwise the server falls back to the two-call `confirmationToken`, and the model asks the user in chat.
