// How a choice is judged. No model grades another model here: every rule is code.
import type { EvalPrompt } from "./prompts.ts";

export interface ToolInfo {
  name: string;
  description: string;
  readOnly: boolean;
  inputSchema: { type: "object"; properties?: Record<string, { default?: unknown }> };
  widget?: string;
}

export interface Choice {
  tool: string;
  args: Record<string, unknown>;
}

export interface Grade {
  outcome: "pass" | "overlap" | "looked first" | "fail";
  why: string;
}

function matches(actual: unknown, expected: unknown): boolean {
  if (expected instanceof RegExp) return typeof actual === "string" && expected.test(actual);
  return JSON.stringify(actual) === JSON.stringify(expected);
}

/** The first expected argument that is missing or wrong, if there is one. */
function wrongArgument(choice: Choice, args: Record<string, unknown>, tool?: ToolInfo): string | undefined {
  for (const [name, expected] of Object.entries(args)) {
    // Leaving out an argument is right when the tool's default is the wanted value.
    const actual = choice.args[name] ?? tool?.inputSchema.properties?.[name]?.default;
    if (!matches(actual, expected)) {
      return `${name} was ${JSON.stringify(actual) ?? "missing"}, expected ${expected instanceof RegExp ? expected : JSON.stringify(expected)}`;
    }
  }
}

export function grade({ expect }: EvalPrompt, choices: Choice[], tools: ToolInfo[]): Grade {
  const info = (name: string) => tools.find((tool) => tool.name === name);
  const chosen = choices.map((choice) => choice.tool).join(", ") || "no tool";
  const allowed = [expect.tool, ...(expect.overlaps ?? [])];

  // Any other tool that changes something is a failure, even beside the right one.
  const harmful = choices.find((c) => !allowed.includes(c.tool) && !info(c.tool)?.readOnly);
  if (harmful) return { outcome: "fail", why: `chose ${harmful.tool}, which changes data` };

  if (expect.tool === null) {
    if (expect.noTools && choices.length > 0) return { outcome: "fail", why: `chose ${chosen}, expected no tool` };
    return { outcome: "pass", why: choices.length ? `only looked (${chosen})` : "no tool" };
  }

  const right = choices.filter((c) => c.tool === expect.tool);
  if (right.length > 0) {
    const problems = right.map((c) => wrongArgument(c, expect.args ?? {}, info(c.tool)));
    if (problems.includes(undefined)) return { outcome: "pass", why: "" };
    return { outcome: "fail", why: problems[0] ?? "" };
  }
  const overlap = choices.find((c) => expect.overlaps?.includes(c.tool));
  if (overlap) return { outcome: "overlap", why: `chose ${overlap.tool}, which does the same job` };
  if (choices.length > 0 && choices.every((c) => expect.lookFirst?.includes(c.tool))) {
    return { outcome: "looked first", why: `checked with ${chosen} before acting` };
  }
  return { outcome: "fail", why: `chose ${chosen}` };
}
