// npm run evals: does Claude pick the right tool, from our descriptions alone?
//
// Part 1 (all 30 prompts) only looks at what the model chooses. Nothing runs.
// Part 2 (a few read-only prompts) attaches the server through the Claude API's
// MCP connector, so the tools really run. It returns no widgets; those are
// checked by hand in manual-pass.md.
//
// It costs a little each time. The cost is printed and saved with the results.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { grade, type Choice, type Grade, type ToolInfo } from "./grade.ts";
import { PROMPTS, type EvalPrompt } from "./prompts.ts";
import { listTools, signIn } from "./server.ts";
import { need, setting } from "./settings.ts";

const MODEL = setting("EVAL_MODEL") ?? "claude-opus-5-6";
/** Dollars per million tokens for the default model: input, output, cache write, cache read. */
const PRICE = MODEL === "claude-opus-5-6" ? { input: 4, output: 20, write: 5, read: 0.2 } : undefined;
// A fixed date, so the same prompt means the same thing in every run.
const SYSTEM =
  "You are the assistant of a small distribution company, connected to its Stockroom server. Today is 2026-12-28. Use the tools when they help. If something you need is missing, ask.";

const server = need("EVAL_SERVER_URL").replace(/\/$/, "");
const client = new Anthropic({ apiKey: need("ANTHROPIC_API_KEY") });
const token = await signIn(server, need("EVAL_USER_EMAIL"), need("EVAL_USER_PASSWORD"));
const tools = await listTools(server, token);
console.log(`Signed in to ${server}. It has ${tools.length} tools.`);

const spent = { input: 0, output: 0, write: 0, read: 0 };

function count(usage: Anthropic.Usage | Anthropic.Beta.BetaUsage): void {
  spent.input += usage.input_tokens;
  spent.output += usage.output_tokens;
  spent.write += usage.cache_creation_input_tokens ?? 0;
  spent.read += usage.cache_read_input_tokens ?? 0;
}

interface Row {
  prompt: EvalPrompt;
  chosen: string;
  grade: Grade;
}

const describe = (choices: { tool: string; args: unknown }[]) =>
  choices.map((c) => `${c.tool}(${JSON.stringify(c.args)})`).join(" + ") || "no tool";

/** Refusals and cut-off answers count as failures: a user would see them too. */
const stopped = (reason: string | null): Grade | undefined =>
  reason === "end_turn" || reason === "tool_use" ? undefined : { outcome: "fail", why: `stopped: ${reason}` };

async function choose(prompt: EvalPrompt): Promise<Row> {
  const response = await client.messages.create({
    model: MODEL,
    max_tokens: 16_000,
    output_config: { effort: "medium" },
    // The tools and this text are the same every time, so all but the first call read them from cache.
    system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
    tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
    messages: [{ role: "user", content: prompt.prompt }],
  });
  count(response.usage);
  const choices: Choice[] = response.content
    .filter((block) => block.type === "tool_use")
    .map((block) => ({ tool: block.name, args: block.input as Record<string, unknown> }));
  return { prompt, chosen: describe(choices), grade: stopped(response.stop_reason) ?? grade(prompt, choices, tools) };
}

async function runLive(prompt: EvalPrompt): Promise<Row> {
  const readOnly = tools.filter((t) => t.readOnly);
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16_000,
    betas: ["mcp-client-2025-11-20"],
    output_config: { effort: "medium" },
    system: SYSTEM,
    mcp_servers: [{ type: "url", name: "stockroom", url: `${server}/mcp`, authorization_token: token }],
    // Everything is off except the read-only tools. The token can't write either.
    tools: [
      {
        type: "mcp_toolset",
        mcp_server_name: "stockroom",
        default_config: { enabled: false },
        configs: Object.fromEntries(readOnly.map((t) => [t.name, { enabled: true }])),
      },
    ],
    messages: [{ role: "user", content: prompt.prompt }],
  });
  count(response.usage);
  const calls = response.content.filter((block) => block.type === "mcp_tool_use");
  const choices = calls.map((c) => ({ tool: c.name, args: c.input as Record<string, unknown> }));
  const failed = response.content.filter((block) => block.type === "mcp_tool_result" && block.is_error);
  const answered = response.content.some((block) => block.type === "text" && block.text.trim());
  let result = stopped(response.stop_reason) ?? grade(prompt, choices, tools);
  if (failed.length > 0) result = { outcome: "fail", why: `${failed.length} tool call(s) returned an error` };
  else if (!answered) result = { outcome: "fail", why: "no answer for the user" };
  return { prompt, chosen: describe(choices), grade: result };
}

/** Run the first alone, so the rest find its tools in the cache; then a few at a time. */
async function runAll(prompts: EvalPrompt[], run: (p: EvalPrompt) => Promise<Row>): Promise<Row[]> {
  const rows = [await run(prompts[0])];
  for (let i = 1; i < prompts.length; i += 5) {
    rows.push(...(await Promise.all(prompts.slice(i, i + 5).map(run))));
    console.log(`  ${rows.length} of ${prompts.length}`);
  }
  return rows;
}

console.log(`Part 1: ${PROMPTS.length} prompts, choice only (${MODEL})`);
const chosen = await runAll(PROMPTS, choose);
const livePrompts = PROMPTS.filter((p) => p.live);
let live: Row[] = [];
if (server.startsWith("https://")) {
  console.log(`Part 2: ${livePrompts.length} read-only prompts, really run`);
  live = await runAll(livePrompts, runLive);
} else {
  console.log("Part 2 skipped: the Claude API can only reach a deployed https server.");
}

const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\s+/g, " ").slice(0, 220);
const table = (rows: Row[]) =>
  [
    "| # | Prompt | Expected | Chosen | Result |",
    "|---|---|---|---|---|",
    ...rows.map(
      ({ prompt, chosen, grade }) =>
        `| ${prompt.id} | ${cell(prompt.prompt)} | ${prompt.expect.tool ?? "change nothing"} | ${cell(chosen)} | ${grade.outcome}${grade.why ? `: ${cell(grade.why)}` : ""} |`,
    ),
  ].join("\n");
const score = (rows: Row[]) =>
  `${rows.filter((r) => r.grade.outcome !== "fail").length} of ${rows.length} passed` +
  ` (${rows.filter((r) => r.grade.outcome === "overlap").length} chose an overlapping tool, ` +
  `${rows.filter((r) => r.grade.outcome === "looked first").length} looked first)`;
const mixedUp = chosen.filter((r) => r.grade.outcome === "fail" || r.grade.outcome === "overlap");
const neverChosen = (all: ToolInfo[]) =>
  all.map((t) => t.name).filter((name) => !chosen.some((r) => r.chosen.includes(`${name}(`)));
const cost = PRICE
  ? `$${((Object.keys(spent) as Array<keyof typeof spent>).reduce((sum, k) => sum + spent[k] * PRICE[k], 0) / 1e6).toFixed(2)}`
  : "unknown for this model";

const now = new Date().toISOString();
const report = `# Eval results, ${now.slice(0, 16).replace("T", " ")} UTC

- **Server:** ${server}
- **Model:** ${MODEL}, effort medium, one try per prompt
- **Choice only:** ${score(chosen)}
- **Really run:** ${live.length ? score(live) : "skipped, the server isn't deployed"}
- **Cost:** ${cost} (${JSON.stringify(spent)} tokens)

One try each is a signal, not a measurement: a prompt can pass today and fail tomorrow.

## Tools the model mixed up

${mixedUp.map((r) => `- **${r.prompt.id}** expected \`${r.prompt.expect.tool ?? "no change"}\`: ${r.grade.why}`).join("\n") || "None."}

Never chosen: ${neverChosen(tools).join(", ") || "none"}.

## Part 1: what the model chose (nothing ran)

${table(chosen)}

## Part 2: read-only prompts that really ran

${live.length ? table(live) : "Skipped."}
`;
mkdirSync("evals/results", { recursive: true });
const file = join("evals/results", `${now.slice(0, 19).replace(/[:T]/g, "-")}.md`);
writeFileSync(file, report);
console.log(`\nChoice only: ${score(chosen)}\n${live.length ? `Really run: ${score(live)}\n` : ""}Cost: ${cost}\nSaved ${file}`);
process.exitCode = [...chosen, ...live].some((r) => r.grade.outcome === "fail") ? 1 : 0;
