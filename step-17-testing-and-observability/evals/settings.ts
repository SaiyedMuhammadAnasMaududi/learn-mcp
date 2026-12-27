// Reads the evals' settings from the environment or the git-ignored .dev.vars.
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

const saved = existsSync(".dev.vars") ? parseEnv(readFileSync(".dev.vars", "utf8")) : {};
export const setting = (name: string): string | undefined => process.env[name] || saved[name];

export function need(name: string): string {
  const value = setting(name);
  if (!value) throw new Error(`${name} is missing. Add it to .dev.vars (see evals/README.md).`);
  return value;
}

// One clear line instead of a stack trace. Node then ends by itself: calling
// process.exit() right after a network request crashes it on Windows.
process.on("uncaughtException", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
