// npm run evals:sheet: writes manual-pass.md from prompts.ts, once. It never overwrites results you typed in.
import { existsSync, writeFileSync } from "node:fs";
import { PROMPTS, type EvalPrompt } from "./prompts.ts";

const FILE = "evals/manual-pass.md";
if (existsSync(FILE)) {
  console.error(`${FILE} already exists. Rename it first if you want a new sheet.`);
  process.exit(1);
}

const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\n/g, "<br>");
const expected = ({ expect: e }: EvalPrompt) => {
  if (!e.tool) return e.noTools ? "No tool; says it can't help" : "Asks or explains; changes nothing";
  const args = Object.entries(e.args ?? {})
    .map(([name, value]) => `${name}: ${value instanceof RegExp ? "about the question" : JSON.stringify(value)}`)
    .join(", ");
  const either = e.overlaps ? ` (or ${e.overlaps.map((o) => `\`${o}\``).join(", ")})` : "";
  return `\`${e.tool}\`${either}${args ? `<br>${cell(args)}` : ""}`;
};
const widget = ({ expect: e }: EvalPrompt) => e.widget?.replace(/^.*\/|\.html$/g, "").replace("-", " ") ?? "none";

writeFileSync(
  FILE,
  `# Manual pass

The same 30 prompts, typed by hand. This is the only place widgets are checked.

## How to do it

1. Connect the server in each app and sign in with your own test account, never a client's.
2. Start a **new chat for each prompt**, so one answer can't help the next. Paste the prompt exactly.
3. Open the tool call in the chat and compare the tool and its arguments with **Expected**. A read-only look first is fine.
4. For W and A prompts, **stop at the confirmation and refuse it**. Choosing the right tool is the test.
5. Reports and imports with made-up numbers (such as RPT-1A2B3C4D) should end in "does not exist". That's a pass.
6. Write **P** or **F** in the column. For F, add a line under Failures with what it did instead.
7. If you change a description because of a failure, run that prompt again and write **F→P**, so the first result stays visible.

Date: ____ · Server version or commit: ____

| # | Prompt | Expected | Widget | claude.ai | Claude Desktop | ChatGPT |
|---|---|---|---|---|---|---|
${PROMPTS.map((p) => `| ${p.id} | ${cell(p.prompt)} | ${expected(p)} | ${widget(p)} | | | |`).join("\n")}

| | claude.ai | Claude Desktop | ChatGPT |
|---|---|---|---|
| **First pass** | /30 | /30 | /30 |
| **Final** | /30 | /30 | /30 |

## Failures

| # | App | What it did instead | Description change | Result after |
|---|---|---|---|---|
| | | | | |
`,
);
console.log(`Wrote ${FILE}`);
