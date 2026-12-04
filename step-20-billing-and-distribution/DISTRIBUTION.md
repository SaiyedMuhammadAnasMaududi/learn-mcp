# Distribution: directory checklist and submission materials (`DISTRIBUTION.md`)

This is what Stockroom would hand to the Claude and ChatGPT directories. Nothing here has been submitted; the step only asks for the materials to be ready.

## Directory readiness checklist

| Requirement | Status | Where |
| --- | --- | --- |
| Remote server over Streamable HTTP at one stable URL | Done | `https://learn-mcp-step-20.anas-fde.workers.dev/mcp` |
| OAuth 2.1 sign-in with protected-resource metadata | Done | `/.well-known/oauth-protected-resource` (also the RFC 9728 path form `/.well-known/oauth-protected-resource/mcp`), Better Auth at `/api/auth` |
| Every tool has a clear title, a description written for the model, and a tight input schema | Done | `src/*.ts` (`registerTool` / `registerAppTool`) |
| Correct annotations: read-only tools say so, destructive tools say so | Done | 15 read-only tools, 3 destructive tools (`remove_member`, `clear_draft`, `cancel_task`), see the tool list below |
| Destructive and costly actions confirm with the user first | Done | `confirmDestructive()` in `src/security.ts`: form elicitation, or a two-call `confirmationToken` fallback |
| Payment never happens in the chat | Done | `upgrade_plan` opens Stripe Checkout through URL-mode elicitation, or returns the link; card details are only entered on Stripe's page |
| Recoverable, plain-language errors (limit reached, not found, forbidden) | Done | e.g. the over-limit tool error names `upgrade_plan` |
| No company or user ID in any tool input; data scoped to the signed-in company | Done | `SECURITY.md`, `tests/tenancy/cross-tenant.test.ts` |
| Small responses: paginated lists, summaries, widgets with small payloads | Done | `list_orders`, `get_sales_dashboard` |
| Works in Claude and in ChatGPT (custom MCP server) | To check by you | screenshots `claude.png`, `chatgpt.png` |
| Privacy policy and terms URLs | To write | Host them beside the server, e.g. `/privacy` and `/terms` (not part of this step's code) |
| A test account for reviewers | To create | Give the email and password only in the directory's private submission form, never in this repo |

## Submission materials

**Name:** Stockroom Sales Assistant

**One-line description:** Ask about your sales, orders and policies, draft and submit orders, import order files, and run sales reports, all scoped to your own company.

**Longer description:** Stockroom connects Claude or ChatGPT to a distributor's own sales data. Ask "how did rice sell last month?" and get a chart; draft an order over a few messages and submit it; upload a CSV of orders and watch the import; start a full sales report that runs in the background and asks an admin to approve it. Every answer is limited to the company you signed in with, and anything destructive or paid asks you first.

**Category:** Business / sales operations

**Auth:** OAuth 2.1 (Better Auth), one company per connection, chosen at sign-in.

**Pricing shown to users:** Free (100 tool calls a month), Pro ($49/month, 5,000 calls), Team ($149/month, 25,000 calls). Upgrades are paid on Stripe Checkout (test mode in this bootcamp).

**Example prompts for reviewers:**
1. "Show me my sales dashboard for this year."
2. "List my last 10 orders."
3. "What's our maximum discount for a new customer?" (cites the policy line, or says it doesn't know)
4. "Add 5 bags of rice for Karachi Foods to my draft, then submit it."
5. "What plan are we on, and how many calls have we used?"

**Tools:**

| Tool | Read-only | Destructive |
| --- | --- | --- |
| `list_orders`, `get_sales_summary`, `find_products`, `search_sales_policy`, `get_sales_dashboard`, `open_order_form` | yes | no |
| `list_my_companies`, `get_company_settings`, `view_draft`, `get_import_status`, `get_task_status`, `get_report_status`, `list_recent_events`, `get_my_plan` | yes | no |
| `create_order`, `add_to_draft`, `submit_draft`, `bulk_import_orders`, `generate_sales_report`, `start_sales_report`, `approve_report`, `subscribe_events`, `update_company_settings`, `update_company_playbook`, `add_policy_document`, `upgrade_plan` | no | no |
| `remove_member`, `clear_draft`, `cancel_task` | no | yes (confirmed first) |

**Data handling:** Business records live in Neon Postgres under forced row-level security per company; sign-in data in Cloudflare D1; settings and caches in Workers KV with company-prefixed keys. Logs pass through `redactSecrets`. No card data is ever seen by the server.
