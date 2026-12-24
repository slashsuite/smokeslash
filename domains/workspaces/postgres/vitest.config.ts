import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    pool: "threads",
    environment: "node",
    include: ["test/**/*.test.ts"],
    globalSetup: ["../../../scripts/test-tmp-scope.ts"],
  },
});
