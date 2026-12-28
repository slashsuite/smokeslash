import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter, basename } from "node:path";
import { expect, onTestFinished, test } from "vitest";

const consumer = `
import * as verify from "@slashsuite/smokeslash/verify";
const { CHECK_IDS, createAdapterRunner, executeReleaseVerify, executeVerify } = verify;
for (const fn of [
  verify.compareBaselineReports, verify.createBaselineComparisonAdapter,
  verify.evaluateDeclaredTablesAndGrants, verify.createDeclaredTablesAndGrantsAdapter,
  verify.verifyOwnershipCleanup, verify.createOwnershipCleanupAdapter,
  verify.verifyRoleScopedReadsAndWrites, verify.createRoleScopedReadsAndWritesAdapter,
  verify.inspectFakeReceipts, verify.createFakeReceiptInspectionAdapter,
  verify.evaluateQueuePropagation, verify.createQueuePropagationAdapter,
]) if (typeof fn !== "function") throw Error("Missing export");

const queue = verify.createQueuePropagationAdapter({
  targets: [
    { tenant: "a", messageId: "one", scope: {kind: "live"} },
    { tenant: "a", messageId: "two", scope: {kind: "uat", workspaceId: "uat"} },
    { tenant: "a", messageId: "three", scope: {kind: "smoke", workspaceId: "test", runId: "run"} },
  ],
  probe: { roundTrip: message => ({...message, deliveryId: message.messageId}) },
});
const partial = createAdapterRunner([queue]);
if ((await executeVerify(partial)).exitCode !== 0 || (await executeReleaseVerify(partial)).exitCode !== 1) throw Error("Partial coverage");
const others = CHECK_IDS.filter(id => id !== queue.check.id).map((id): verify.VerifyCheckAdapter => ({
  check: {id, required: true},
  run: () => ({id, status: "passed", checkedCount: 1}),
}));
const result = await executeReleaseVerify(createAdapterRunner([queue, ...others]));
if (result.exitCode !== 0 || result.report.counts.passed !== 6) throw Error(result.output);
console.log("verified");
`;

test("the clean release tarball supports a typed standalone host and the bin", () => {
  const root = mkdtempSync(join(tmpdir(), "pack-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const stage = join(root, "stage");
  const host = join(root, "host");
  mkdirSync(host);
  mkdirSync(join(stage, "apps/cli"), { recursive: true });
  for (const file of [
    "LICENSE",
    "NOTICE",
    "tsconfig.base.json",
    "apps/cli/package.json",
    "apps/cli/src",
    "apps/cli/tsconfig.verify.json",
  ]) {
    cpSync(join(import.meta.dirname, "../../..", file), join(stage, file), { recursive: true });
  }
  symlinkSync(join(import.meta.dirname, "../node_modules"), join(stage, "apps/cli/node_modules"));
  expect(run(stage, "node", "-p", "typeof process.versions.bun").trim()).toBe("undefined");
  run(stage, "npm", "pack", "./apps/cli", "--pack-destination", root, "--silent");
  const archive = readdirSync(root).find((name) => name.endsWith(".tgz"));
  if (!archive) throw new Error("No package");
  writeFileSync(join(host, "package.json"), '{"type":"module"}');
  run(host, "npm", "install", "--offline", "--no-audit", join(root, archive));
  writeFileSync(join(host, "host.ts"), consumer);
  run(host, "tsc", "--strict", "--noEmit", "--module", "nodenext", "--target", "esnext", "host.ts");
  expect(run(host, "bun", "host.ts").trim()).toBe("verified");
  expect(run(host, "./node_modules/.bin/smokeslash", "greet", "release")).toContain("release");
}, 30000);

// bun --bun prepends a node shim. Run npm under Node as release.yml does.
const path = process.env.PATH?.split(delimiter)
  .filter((dir) => !basename(dir).startsWith("bun-node-"))
  .join(delimiter);
const run = (cwd: string, cmd: string, ...args: string[]) =>
  execFileSync(cmd, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, PATH: path, npm_config_offline: "true" },
  });
