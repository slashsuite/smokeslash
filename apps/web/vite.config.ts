import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { captureHost } from "./capture-host.ts";
import { workspaceHost } from "./workspace-host.ts";

export default defineConfig({
  // Keep Vite's default denials and keep the synthetic provider source off the dev server.
  server: {
    fs: {
      deny: [
        ".env",
        ".env.*",
        "*.{crt,pem,key,p12,pfx,cer,der}",
        ".npmrc",
        ".yarnrc.yml",
        "**/.git/**",
        "capture-fixtures.ts",
        "captures.spec.ts",
      ],
    },
  },
  resolve: { tsconfigPaths: true },
  plugins: [
    {
      name: "local-captures",
      configureServer: captureHost,
      configurePreviewServer: captureHost,
    },
    {
      name: "local-inspections",
      configureServer: workspaceHost,
      configurePreviewServer: workspaceHost,
    },
    cloudflare({
      viteEnvironment: { name: "ssr" },
      // The plugin probes for a free debugger port starting at 9229, and two runs probing at once
      // both get it (EADDRINUSE). Nothing here attaches a debugger.
      inspectorPort: false,
    }),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ],
});
