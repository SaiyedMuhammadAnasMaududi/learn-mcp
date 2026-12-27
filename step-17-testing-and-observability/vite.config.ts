import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [cloudflare()],
  // Same local address as the earlier steps (http://localhost:8787).
  server: { port: 8787 },
});
