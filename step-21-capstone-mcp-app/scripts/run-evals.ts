// Tool-selection evals through the Claude API's MCP connector.
//
// For each prompt in evals/tool-selection.json, Claude connects to the live
// MCP server (as a real signed-in user) and we record which tool it chose.
// Results are written to evals/results/<timestamp>.json so they can be
// committed beside the manual pass in Claude and ChatGPT.
//
// Run it:
//   ant auth login            # or set ANTHROPIC_API_KEY
//   MCP_SERVER_URL=https://learn-mcp-step-NN.<you>.workers.dev/mcp \
//   MCP_AUTH_TOKEN=<an OAuth access token for a TEST user> \
//   npm run evals
//
// Without MCP_SERVER_URL and MCP_AUTH_TOKEN it only validates the eval file,
// which is what CI does (CI has no signed-in user).
import Anthropic from "@anthropic-ai/sdk";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

interface EvalPrompt {
  id: number;
  prompt: string;
  expectedTool: string;
  expectedWidget?: string;
}

const rootDir = join(import.meta.dirname, "..");
const cases = JSON.parse(
  await readFile(join(rootDir, "evals", "tool-selection.json"), "utf8"),
) as EvalPrompt[];

// Offline check: every case is well formed and ids are unique.
const ids = new Set<number>();
for (const c of cases) {
  if (!c.prompt || !c.expectedTool || ids.has(c.id)) {
    console.error(`Invalid or duplicate eval case: ${JSON.stringify(c)}`);
    process.exit(1);
  }
  ids.add(c.id);
}

const mcpUrl = process.env.MCP_SERVER_URL;
const mcpToken = process.env.MCP_AUTH_TOKEN;
if (!mcpUrl || !mcpToken) {
  console.log(
    `Offline eval check: ${cases.length} prompts in evals/tool-selection.json are valid. ` +
      "Set MCP_SERVER_URL and MCP_AUTH_TOKEN (and sign in with `ant auth login` or set ANTHROPIC_API_KEY) to run them live.",
  );
  process.exit(0);
}

// The SDK finds credentials itself: ANTHROPIC_API_KEY, or the `ant auth login` profile.
const client = new Anthropic();

// The connector runs Claude's whole tool loop on the live server, so keep the
// eval from changing real data: one tool call, and never confirm anything.
const SYSTEM =
  "You are being evaluated on tool choice for the Stockroom Inventory MCP server. " +
  "Call the single most appropriate tool once and then stop. " +
  "If a tool asks for confirmation, do not call it again and do not send a confirmationToken.";

const results: Array<{
  id: number;
  prompt: string;
  expectedTool: string;
  chosenTools: string[];
  pass: boolean;
  stopReason: string | null;
}> = [];

for (const c of cases) {
  const response = await client.beta.messages.create({
    model: "claude-opus-5-5",
    max_tokens: 4096,
    betas: ["mcp-client-2025-11-20", "server-side-fallback-2026-07-01"],
    // If a safety classifier declines, the API retries on a fallback model in the same call.
    fallbacks: "default",
    system: SYSTEM,
    mcp_servers: [
      { type: "url", url: mcpUrl, name: "stockroom", authorization_token: mcpToken },
    ],
    tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom" }],
    messages: [{ role: "user", content: c.prompt }],
  });

  const chosenTools = response.content
    .filter((b) => b.type === "mcp_tool_use")
    .map((b) => (b as { name: string }).name);
  const pass = chosenTools[0] === c.expectedTool;
  results.push({
    id: c.id,
    prompt: c.prompt,
    expectedTool: c.expectedTool,
    chosenTools,
    pass,
    stopReason: response.stop_reason,
  });
  console.log(`${pass ? "PASS" : "FAIL"} #${c.id}: expected ${c.expectedTool}, got ${chosenTools[0] ?? "(no tool)"}`);
}

const passed = results.filter((r) => r.pass).length;
const outDir = join(rootDir, "evals", "results");
await mkdir(outDir, { recursive: true });
const outFile = join(outDir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
await writeFile(
  outFile,
  JSON.stringify({ model: "claude-opus-5-5", server: mcpUrl, passed, total: cases.length, results }, null, 2) + "\n",
);
console.log(`\nLive Claude MCP evals: ${passed}/${cases.length} passed. Results: ${outFile}`);
if (passed < cases.length) process.exit(1);
