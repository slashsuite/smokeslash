import { defineConfig } from "vitest/config";

// Run under the Bun runtime (`bun --bun vitest`): the tests use Bun APIs.
// threads, not forks: Bun's child_process lacks channel.unref, which the forks pool calls.
const include = ["test/**/*.test.ts"];

export default defineConfig({
  test: {
    pool: "threads",
    environment: "node",
    include,
    globalSetup: ["./test-tmp-scope.ts"],
  },
});
