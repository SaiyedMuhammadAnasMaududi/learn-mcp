import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
      // Tests insert readable tokens; production stores only hashes.
      miniflare: { bindings: { TEST_RAW_TOKENS: "1" } },
      remoteBindings: false,
    }),
  ],
});
