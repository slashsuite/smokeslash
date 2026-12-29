import manifest from "../package.json";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter, basename } from "node:path";
import { expect, onTestFinished, test } from "vitest";

const consumer = `
import * as verify from "@slashsuite/smokeslash/verify";
const { CHECK_IDS, createAdapterRunner, executeReleaseVerify, executeVerify } = verify;
for (const fn of [
  verify.verifyDeployment, verify.createBombadilAdapter,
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
  const host = join(root, "host");
  mkdirSync(host);
  const destination = process.env.SMOKESLASH_PACK_DIR ?? root;
  const archive = run(
    join(import.meta.dirname, ".."),
    "npm",
    "pack",
    "./dist",
    "--pack-destination",
    destination,
    "--silent",
  ).trim();
  const tarball = join(destination, archive);
  const entries = run(root, "tar", "tzf", tarball).trim().split("\n");
  checkInventory(entries);
  process.stdout.write(
    archive +
      " " +
      entries.length +
      " files sha512-" +
      new Bun.CryptoHasher("sha512").update(readFileSync(tarball)).digest("base64") +
      "\n",
  );
  writeFileSync(join(host, "package.json"), '{"type":"module"}');
  run(host, "npm", "install", "--offline", "--no-audit", tarball);
  for (const peer of ["react", "react-dom", "@slashsuite/ui-react", "drizzle-orm"])
    expect(existsSync(join(host, "node_modules", peer))).toBe(false);
  for (const entry of entries) {
    const content = readFileSync(
      join(host, "node_modules/@slashsuite/smokeslash", entry.slice(8)),
      "utf8",
    );
    expect(content).not.toMatch(
      /workspace:\*|@slashsuite\/smokeslash-|BEGIN PRIVATE KEY|\.\.\/\.\.\/domains\//,
    );
  }
  const bin = "./node_modules/.bin/smokeslash";
  expect(run(host, bin, "--version")).toContain(manifest.version);
  expect(run(host, bin, "verify", "--example")).toContain("PASSED");
  const broken = spawnSync(bin, ["verify", "--example", "--broken", "queue-propagation"], {
    cwd: host,
    encoding: "utf8",
  });
  expect(broken.status).toBe(1);
  expect(broken.stdout).toContain("FAILED");
  writeFileSync(join(host, "host.ts"), consumer);
  run(host, "tsc", "--strict", "--noEmit", "--module", "nodenext", "--target", "esnext", "host.ts");
  expect(run(host, "bun", "host.ts").trim()).toBe("verified");
  expect(run(host, "./node_modules/.bin/smokeslash", "greet", "release")).toContain("release");
  for (const ui of ["0.19.0", "0.19.4"]) {
    const cwd = join(root, ui);
    mkdirSync(cwd);
    writeFileSync(
      join(cwd, "package.json"),
      JSON.stringify({
        type: "module",
        dependencies: {
          "@slashsuite/smokeslash": "file:" + tarball,
          "@slashsuite/ui-react": ui,
          react: "19.3.1",
          "react-dom": "19.3.1",
          "drizzle-orm": "0.45.4",
          "@types/react": "19.3.4",
          "@types/react-dom": "19.3.0",
          "@types/bun": "1.5.0",
        },
      }),
    );
    run(cwd, "bun", "install", "--ignore-scripts");
    for (const name of ui === "0.19.0" ? ["host", "postgres"] : ["host"]) {
      writeFileSync(
        join(cwd, name + ".ts"),
        readFileSync(join(import.meta.dirname, name + ".txt")),
      );
      run(
        cwd,
        "tsc",
        "--strict",
        "--noEmit",
        "--module",
        "preserve",
        "--types",
        "bun",
        "--target",
        "esnext",
        ...(name === "postgres" ? ["--skipLibCheck"] : []),
        name + ".ts",
      );
      run(cwd, "bun", name + ".ts");
    }
  }
}, 120000);

// bun --bun prepends a node shim. Run npm under Node as release.yml does.
const path = process.env.PATH?.split(delimiter)
  .filter((dir) => !basename(dir).startsWith("bun-node-"))
  .join(delimiter);
const run = (cwd: string, cmd: string, ...args: string[]) =>
  execFileSync(cmd, args, {
    cwd,
    stdio: cmd === "tsc" ? "inherit" : ["ignore", "pipe", "inherit"],
    encoding: "utf8",
    env: { ...process.env, PATH: path },
  });

function checkInventory(entries: string[]) {
  const allowed = [
    "LICENSE",
    "NOTICE",
    "README.md",
    "package.json",
    "lifecycle.sql",
    "index.js",
    "verify/index.js",
  ];
  for (const name of "baseline bombadil cleanup command deploy grants-parse grants index model queue receipts render roles-eval roles-parse roles runner scope types validate".split(
    " ",
  ))
    allowed.push("verify/" + name + ".d.ts");
  const modules = {
    "workspaces/engine": "index store",
    "workspaces/postgres": "index policy",
    "workspaces/ui": "index",
    "capture/engine": "index memory redact types",
    "capture/api":
      "calendar-types calendar-validate calendar gmail http-auth http-context http-google http-types http-whatsapp http index mime shared whatsapp-media whatsapp-template whatsapp-types whatsapp",
  };
  for (const [domain, names] of Object.entries(modules)) {
    for (const name of names.split(" ")) {
      const modulePath = "domains/" + domain + "/src/" + name;
      allowed.push(modulePath + ".js", modulePath + ".d.ts");
    }
  }
  expect(entries.toSorted()).toEqual(allowed.map((file) => "package/" + file).toSorted());
}
