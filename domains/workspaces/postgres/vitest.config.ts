import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: process.env.COMPILED
      ? { "../src/index.ts": import.meta.dirname + "/dist/index.js" }
      : {},
  },
  test: {
    pool: "threads",
    environment: "node",
    include: ["test/**/*.test.ts"],
    globalSetup: ["../../../scripts/test-tmp-scope.ts"],
  },
});
