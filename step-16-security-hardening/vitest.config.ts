import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
      // Fixed test values, so tests never use or need your real local secrets.
      miniflare: {
        bindings: {
          BETTER_AUTH_SECRET: "test-only-better-auth-secret-0123456789",
          CONFIRMATION_KEY: "test-only-confirmation-key-0123456789ab",
        },
      },
      remoteBindings: false,
    }),
  ],
});
