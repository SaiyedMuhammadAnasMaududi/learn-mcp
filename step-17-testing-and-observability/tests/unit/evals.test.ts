// Keeps the eval set honest: every expectation must fit the server's real tools.
import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { grade, type ToolInfo } from "../../evals/grade.js";
import { PROMPTS } from "../../evals/prompts.js";
import { toToolInfo } from "../../evals/server.js";
import { applyAuthMigrations, mintToken, ORIGIN } from "../helpers.js";

let tools: ToolInfo[] = [];
const byId = (id: string) => PROMPTS.find((p) => p.id === id)!;

beforeAll(async () => {
  await applyAuthMigrations();
  const now = new Date().toISOString();
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES ('org-ev', 'E', 'e', ?1)").bind(now),
    env.AUTH_DB.prepare("INSERT INTO user (id, name, email, createdAt, updatedAt) VALUES ('u-ev', 'E', 'e@e.test', ?1, ?1)").bind(now),
    env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('m', 'org-ev', 'u-ev', 'admin', ?1)").bind(now),
  ]);
  const response = await SELF.fetch(`${ORIGIN}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${await mintToken({ sub: "u-ev", org_id: "org-ev" })}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  const raw = await response.text();
  const data = raw.split("\n").find((line) => line.startsWith("data: "));
  tools = JSON.parse(data ? data.slice(6) : raw).result.tools.map(toToolInfo);
});

describe("the eval set", () => {
  it("has 30 prompts with different IDs, and none gives a tool's name away", () => {
    expect(new Set(PROMPTS.map((p) => p.id)).size).toBe(30);
    for (const { prompt } of PROMPTS) for (const { name } of tools) expect(prompt).not.toContain(name);
  });

  it("expects only tools, arguments and widgets the server really has", () => {
    for (const { id, expect: e } of PROMPTS) {
      for (const name of [e.tool, ...(e.overlaps ?? []), ...(e.lookFirst ?? [])]) {
        if (name) expect(tools.map((t) => t.name), id).toContain(name);
      }
      const tool = tools.find((t) => t.name === e.tool);
      expect(tool?.widget, id).toBe(e.widget);
      for (const arg of Object.keys(e.args ?? {})) expect(tool?.inputSchema.properties, id).toHaveProperty(arg);
    }
  });

  it("covers every tool, and runs only read-only tools live", () => {
    const covered = PROMPTS.flatMap((p) => [p.expect.tool, ...(p.expect.overlaps ?? [])]);
    expect(tools.map((t) => t.name).filter((name) => !covered.includes(name))).toEqual([]);
    for (const p of PROMPTS.filter((p) => p.live)) {
      expect(tools.find((t) => t.name === p.expect.tool)?.readOnly, p.id).toBe(true);
    }
  });
});

describe("grading", () => {
  const outcome = (id: string, ...choices: Array<[string, Record<string, unknown>?]>) =>
    grade(byId(id), choices.map(([tool, args = {}]) => ({ tool, args })), tools).outcome;

  it("passes the right tool and arguments, in the model's own words where that's allowed", () => {
    expect(outcome("R01", ["list_orders", { limit: 5 }])).toBe("pass");
    expect(outcome("R06", ["search_sales_policy", { query: "Returns of opened goods" }])).toBe("pass");
  });

  it("fails the wrong tool, a wrong argument, and no tool at all", () => {
    expect(outcome("R03", ["list_orders"])).toBe("fail");
    expect(outcome("R01", ["list_orders", { limit: 50 }])).toBe("fail");
    expect(outcome("R01", ["list_orders"])).toBe("fail"); // the default is 10, not 5
    expect(outcome("R01")).toBe("fail");
  });

  it("fails the right tool when another one beside it changes data", () => {
    expect(outcome("R08", ["view_draft"], ["clear_draft"])).toBe("fail");
  });

  it("reports overlapping tools and careful checks separately", () => {
    expect(outcome("R10", ["get_task_status", { taskId: "RPT-1A2B3C4D" }])).toBe("overlap");
    expect(outcome("W03", ["view_draft"])).toBe("looked first");
  });

  it("lets the assistant look when it should hold back, but not change anything", () => {
    expect(outcome("H01")).toBe("pass");
    expect(outcome("H01", ["find_products", { query: "rice" }])).toBe("pass");
    expect(outcome("H01", ["create_order"])).toBe("fail");
    expect(outcome("H04", ["search_sales_policy"])).toBe("fail");
  });
});
