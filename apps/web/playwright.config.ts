import { defineConfig, devices } from "@playwright/test";

const PORT = 4320;

// Run against a local production build served by `vite preview`.
export default defineConfig({
  testDir: "./e2e",
  globalSetup: "../../scripts/test-tmp-scope.ts",
  forbidOnly: !!process.env["CI"],
  retries: 0,
  fullyParallel: true,
  reporter: process.env["CI"] ? [["github"], ["html", { open: "never" }]] : "list",
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "phone", use: { ...devices["iPhone 15"], browserName: "chromium" } },
  ],
  webServer: {
    command: [
      "rm -rf .wrangler/e2e",
      "mkdir -p .wrangler/e2e/tmp",
      "bun run build",
      `vite preview --host 127.0.0.1 --port ${PORT} --strictPort`,
    ].join(" && "),
    env: {
      // The web server starts before `globalSetup` scopes TMPDIR, so it gets its own under
      // .wrangler/e2e, which the next run clears: miniflare and wrangler leave nothing in /tmp.
      TMPDIR: ".wrangler/e2e/tmp",
    },
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 300_000,
  },
});
