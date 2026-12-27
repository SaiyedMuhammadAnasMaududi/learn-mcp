import { requireScopes, type McpServer, type ScopeChallengeHandler } from "@modelcontextprotocol/server";

/** What a token may do. The user's role in the database is checked separately. */
export const READ = "sales:read";
export const WRITE = "sales:write";
export const ADMIN = "company:admin";

/** Scopes our /mcp resource accepts, advertised to clients. */
export const MCP_SCOPES = [READ, WRITE, ADMIN];

/** Asked for on first connect. ADMIN is requested later, by the first admin tool's 403. */
export const DEFAULT_SCOPES = [READ, WRITE];

type ScopeList = readonly [string, ...string[]];
const read: ScopeList = [READ];
const write: ScopeList = [READ, WRITE];
const admin: ScopeList = [READ, ADMIN];

/** Every tool and the scopes it needs. A tool missing here can't be registered. */
export const TOOL_SCOPES: Readonly<Record<string, ScopeList>> = {
  list_my_companies: read,
  get_company_settings: read,
  view_draft: read,
  get_import_status: read,
  get_report_status: read,
  get_task_status: read,
  list_recent_events: read,
  list_orders: read,
  get_sales_summary: read,
  open_order_form: read,
  search_sales_policy: read,
  find_products: read,

  add_to_draft: write,
  clear_draft: write,
  submit_draft: write,
  create_order: write,
  bulk_import_orders: write,
  start_sales_report: write,
  generate_sales_report: write,
  cancel_task: write,
  subscribe_events: write,

  update_company_settings: admin,
  update_company_playbook: admin,
  add_policy_document: admin,
  remove_member: admin,
  approve_report: admin,
};

/**
 * Attach requireScopes to every tool registered after this call. The SDK runs
 * it before the tool and answers HTTP 403 insufficient_scope when it fails.
 */
export function enforceToolScopes(server: McpServer, onRefused?: (tool: string) => void): void {
  // registerTool has several generic overloads; only the config (2nd argument) changes.
  const target = server as unknown as { registerTool: (...args: unknown[]) => unknown };
  const original = target.registerTool.bind(server);
  target.registerTool = (name, config, ...rest) => {
    const scopes = TOOL_SCOPES[String(name)];
    if (!scopes) throw new Error(`Tool "${String(name)}" has no entry in TOOL_SCOPES.`);
    const check = requireScopes(...scopes);
    const scopeChallenge: ScopeChallengeHandler = async (context) => {
      const challenge = await check(context);
      if (challenge) onRefused?.(String(name));
      return challenge;
    };
    return original(
      name,
      { ...(config as object), scopeChallenge },
      ...rest,
    );
  };
}
