// Test users and companies for the integration tests. Users are created in the
// local sign-in database; their sales rows go to the tests' own Neon branch.
import { env, SELF } from "cloudflare:test";
import { afterAll, beforeAll } from "vitest";
import { forTenant, resolveTenantDb } from "../../src/db.js";
import type { TenantTier } from "../../src/tenant.js";
import { applyAuthMigrations, confirmTwice, mintToken, ORIGIN } from "../helpers.js";

// any: raw JSON-RPC responses
type Json = any;

// A new name each run, so two runs at once (your computer and CI) can't collide.
const run = `test-${crypto.randomUUID().slice(0, 8)}`;
export const COMPANY_A = `${run}-a`;
export const COMPANY_B = `${run}-b`;
export const ENTERPRISE = `${run}-e`;

interface Company {
  id: string;
  tier: TenantTier;
  customer: string;
  ricePrice: number;
  /** id, date, status, then [product, quantity, unit price in cents] lines */
  orders: Array<[string, string, string, Array<[string, number, number]>]>;
}

// A and B use the same order, customer and product IDs on purpose: only the
// company tells their rows apart. A's IDs are deliberately not in date order.
const COMPANIES: Company[] = [
  {
    id: COMPANY_A,
    tier: "shared",
    customer: "Amna's Customer",
    ricePrice: 2500,
    orders: [
      ["ORD-9001", "2026-01-10", "fulfilled", [["prod-rice", 2, 2500]]],
      ["ORD-1002", "2026-02-10", "confirmed", [["prod-tea", 10, 1400]]],
      ["ORD-5003", "2026-03-05", "cancelled", [["prod-rice", 4, 2500]]],
      ["ORD-2004", "2026-03-20", "pending", [["prod-rice", 1, 2500], ["prod-tea", 1, 1400]]],
    ],
  },
  {
    id: COMPANY_B,
    tier: "shared",
    customer: "Chen's Secret Customer",
    ricePrice: 9999,
    orders: [["ORD-9001", "2026-01-15", "fulfilled", [["prod-rice", 1, 9999]]]],
  },
  {
    id: ENTERPRISE,
    tier: "enterprise",
    customer: "Dina's Enterprise Customer",
    ricePrice: 2500,
    orders: [["ORD-7001", "2026-04-01", "fulfilled", [["prod-rice", 3, 2500]]]],
  },
];

async function signUpUsers(): Promise<void> {
  await applyAuthMigrations();
  const now = new Date().toISOString();
  const org = "INSERT INTO organization (id, name, slug, createdAt, metadata) VALUES (?1, ?1, ?1, ?2, ?3)";
  const user = "INSERT INTO user (id, name, email, createdAt, updatedAt) VALUES (?1, ?1, ?1 || '@test.example', ?2, ?2)";
  const member = "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?1, ?3, ?4)";
  await env.AUTH_DB.batch([
    ...COMPANIES.map((c) => env.AUTH_DB.prepare(org).bind(c.id, now, JSON.stringify({ tier: c.tier }))),
    ...["amna", "bilal", "chen", "dina"].map((id) => env.AUTH_DB.prepare(user).bind(id, now)),
    env.AUTH_DB.prepare(member).bind("amna", COMPANY_A, "admin", now),
    env.AUTH_DB.prepare(member).bind("bilal", COMPANY_A, "member", now),
    env.AUTH_DB.prepare(member).bind("chen", COMPANY_B, "admin", now),
    env.AUTH_DB.prepare(member).bind("dina", ENTERPRISE, "admin", now),
  ]);
}

/** Run SQL as the app does: the app's role, inside one company's transaction. */
export function sql(orgId: string, text: string, params: unknown[] = []) {
  const tier = COMPANIES.find((c) => c.id === orgId)?.tier ?? "shared";
  return forTenant(resolveTenantDb(env, { tier }), orgId, (tx) => tx.query(text, params));
}

async function seed(c: Company): Promise<void> {
  await forTenant(resolveTenantDb(env, { tier: c.tier }), c.id, async (tx) => {
    await tx.query("INSERT INTO categories (org_id, id, name) VALUES ($1, 'cat-1', 'Food')", [c.id]);
    await tx.query(
      "INSERT INTO customers (org_id, id, name, email, city) VALUES ($1, 'cust-1', $2, 'buyer@test.example', 'Karachi')",
      [c.id, c.customer],
    );
    await tx.query(
      `INSERT INTO products (org_id, id, category_id, sku, name, description, catalog_price_cents) VALUES
         ($1, 'prod-rice', 'cat-1', 'RICE', 'Basmati Rice', 'long grain rice', $2),
         ($1, 'prod-tea', 'cat-1', 'TEA', 'Green Tea', 'loose leaf tea', 1400)`,
      [c.id, c.ricePrice],
    );
    // One statement per table, because every round trip to Neon is slow.
    await tx.query(
      `INSERT INTO orders (org_id, id, customer_id, order_date, status)
       SELECT $1, o->>0, 'cust-1', (o->>1)::date, o->>2 FROM jsonb_array_elements($2::jsonb) o`,
      [c.id, JSON.stringify(c.orders)],
    );
    await tx.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price_cents)
       SELECT $1, o->>0, l->>0, (l->>1)::int, (l->>2)::int
       FROM jsonb_array_elements($2::jsonb) o, jsonb_array_elements(o->3) l`,
      [c.id, JSON.stringify(c.orders)],
    );
  });
}

/** Delete what a run created. The audit log stays, because the app's role can't delete from it. */
async function cleanUp(c: Company): Promise<void> {
  const tables = ["import_rows", "imports", "policy_passages", "policy_documents", "order_items", "orders", "products", "customers", "categories"];
  await forTenant(resolveTenantDb(env, { tier: c.tier }), c.id, async (tx) => {
    for (const table of tables) await tx.query(`DELETE FROM ${table} WHERE org_id = $1`, [c.id]);
  });
}

/** Create the users and companies before a file's tests, and remove the rows after. */
export function useTestCompanies(): void {
  beforeAll(async () => {
    await signUpUsers();
    await Promise.all(COMPANIES.map(seed));
  });
  afterAll(async () => {
    await Promise.all(COMPANIES.map(cleanUp));
  });
}

/** A signed-in person whose assistant calls the Worker over MCP, like a real client. */
function person(userId: string, orgId: string) {
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Json> => {
    const response = await SELF.fetch(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${await mintToken({ sub: userId, org_id: orgId })}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const raw = await response.text();
    const data = raw.split("\n").find((line) => line.startsWith("data: "));
    return JSON.parse(data ? data.slice("data: ".length) : raw);
  };
  return {
    call,
    /** The tool's structured result. Fails the test if the tool returned an error. */
    get: async (name: string, args: Record<string, unknown> = {}): Promise<Json> => {
      const { result } = await call(name, args);
      if (!result || result.isError) throw new Error(`${name} failed: ${result?.content?.[0]?.text}`);
      return result.structuredContent;
    },
    /** Call a tool that asks first, then type the word it asked for. */
    confirm: async (name: string, args: Record<string, unknown> = {}): Promise<Json> =>
      (await confirmTwice((a) => call(name, a), args)).result,
  };
}

/** Admin and member of company A, admin of company B, admin of the enterprise company. */
export const amna = person("amna", COMPANY_A);
export const bilal = person("bilal", COMPANY_A);
export const chen = person("chen", COMPANY_B);
export const dina = person("dina", ENTERPRISE);

/** Background work finishes later, so ask again until it has. */
export async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let i = 0; i < 25; i++) {
    const value = await read();
    if (done(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("Timed out waiting for background work.");
}
