import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createBombadilAdapter, verifyDeployment } from "../src/verify/index.ts";

import { event, fixture } from "./minerals.ts";
const executable = process.env.SMOKESLASH_BOMBADIL;
test.runIf(executable).each(["ruby", "corrupt"])(
  "Bombadil explores the disposable mineral counter with %s",
  async (mineral) => {
    const { host, recordRuby } = fixture();
    const root = mkdtempSync(join(tmpdir(), "minerals-"));
    let write: ((observe: boolean) => Promise<void>) | undefined;

    let observations = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        if (request.method === "GET")
          return new Response(
            mineral === "corrupt" ? "<output>corrupt</output>" : "<output>amber</output>",
            {
              headers: { "Content-Type": "text/html" },
            },
          );
        if (request.headers.get("origin") !== server.url.origin || !write)
          return new Response(null, { status: 403 });
        await write(new URL(request.url).pathname === "/observe");
        return new Response(mineral);
      },
    });
    try {
      const origin = server.url.origin;
      const spec = join(root, "minerals.ts");
      copyFileSync(join(import.meta.dirname, "minerals.txt"), spec);
      const adapter = createBombadilAdapter(executable!, spec);
      const evidence = host.evidence.bind(host);
      host.explore = async (run, guard) => {
        write = async (observe) => {
          await guard(run, "bombadil");
          if (observe) {
            observations++;
            return;
          }
          await recordRuby(run, guard);
        };
        return adapter(run, guard);
      };
      host.evidence = async (run) => ({
        ...(await evidence(run)),
        properties: observations,
      });
      const result = await verifyDeployment(
        { ...event, origin },
        { ...host, target: { ...host.target, origin } },
      );
      expect(result).toMatchObject(
        mineral === "ruby"
          ? { verdict: "verified", exitCode: 0 }
          : { verdict: "unverified", exitCode: 1, phase: "bombadil" },
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
      await server.stop(true);
    }
  },
  65000,
);
