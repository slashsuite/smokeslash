import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "smokeslash-web",
    entrypoint: "./src/server.ts",
    compatibilityDate: "2025-09-02",
    compatibilityFlags: ["nodejs_compat"],
    // Observability enables Worker source maps in the Vite plugin.
    observability: { enabled: true },
  },
});
