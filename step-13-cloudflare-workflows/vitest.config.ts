import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Tests insert readable tokens; production stores only hashes.
      miniflare: { bindings: { TEST_RAW_TOKENS: "1" } },
      remoteBindings: false,
    }),
  ],
});
