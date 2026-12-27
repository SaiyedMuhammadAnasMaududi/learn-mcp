import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Integration tests run real SQL on their own Neon branch, never the app's.
// The addresses come from the environment (CI) or this git-ignored file.
const FILE = ".dev.vars.tests";
const saved = existsSync(FILE) ? parseEnv(readFileSync(FILE, "utf8")) : {};
const shared = process.env.TEST_DATABASE_URL || saved.TEST_DATABASE_URL;
const enterprise = process.env.TEST_ENTERPRISE_DATABASE_URL || saved.TEST_ENTERPRISE_DATABASE_URL;

for (const url of [shared, enterprise]) {
  // The owner role skips row-level security, so the isolation tests would prove nothing.
  if (url && new URL(url).username !== "stockroom_app") {
    throw new Error("The test database must be opened as stockroom_app, the role the app uses.");
  }
}

// `npm run test:unit` uses the default mode, `npm run test:integration` the other.
export default defineConfig(({ mode }) => {
  const integration = mode === "integration";
  if (integration && (!shared || !enterprise)) {
    // Fail, never skip: a skipped isolation test looks the same as a passing one.
    throw new Error(`No test database. Copy ${FILE}.example to ${FILE} and fill it in.`);
  }
  return {
    plugins: [
      cloudflareTest({
        config: true,
        miniflare: {
          // Fixed test values, so tests never use or need your real local secrets.
          bindings: {
            BETTER_AUTH_SECRET: "test-only-better-auth-secret-0123456789",
            CONFIRMATION_KEY: "test-only-confirmation-key-0123456789ab",
          },
          ...(integration ? { hyperdrives: { HYPERDRIVE: shared!, HYPERDRIVE_ENTERPRISE: enterprise! } } : {}),
        },
        remoteBindings: false,
      }),
    ],
    test: integration
      ? // Every query crosses the internet to Neon, so allow more time.
        { include: ["tests/integration/**/*.test.ts"], testTimeout: 60_000, hookTimeout: 60_000 }
      : { include: ["tests/**/*.test.ts"], exclude: ["tests/integration/**"] },
  };
});
