import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      remoteBindings: false,
      // Test-only signing secret so destructive-tool confirmations can be
      // sealed and verified in the Workers runtime. Never a real secret.
      miniflare: { bindings: { TEST_RAW_TOKENS: "1", BETTER_AUTH_SECRET: "test-only-confirmation-secret-0123456789" } },
    }),
  ],
});
