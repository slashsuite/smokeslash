import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";

export const root = join(import.meta.dirname, "../..");
export const path = process.env.PATH?.split(delimiter)
  .filter((dir) => !basename(dir).startsWith("bun-node-"))
  .join(delimiter);

// Run Nx with the same Node runtime as Actions. Each child owns its Git history,
// workspace root, caches and release writes. No registry or GitHub calls.
export function fixture(body: string) {
  const cwd = fs.mkdtempSync(join(tmpdir(), "release-"));
  const env = { PATH: path, HOME: cwd, TMPDIR: cwd, NX_DAEMON: "false", GIT_CONFIG_NOSYSTEM: "1" };
  const run = (cmd: string, ...args: string[]) =>
    execFileSync(cmd, args, { cwd, env, encoding: "utf8" });
  for (const name of [
    "nx.json",
    "scripts/release.ts",
    "scripts/release-propagation.ts",
    "scripts/release-version-actions.ts",
  ]) {
    fs.mkdirSync(dirname(join(cwd, name)), { recursive: true });
    fs.copyFileSync(join(root, name), join(cwd, name));
  }
  fs.mkdirSync(join(cwd, "node_modules"));
  for (const name of ["nx", "@nx", "@sigstore", "zod"])
    fs.symlinkSync(join(root, "node_modules", name), join(cwd, "node_modules", name));
  const sigstore = join(cwd, "node_modules/sigstore");
  fs.mkdirSync(sigstore);
  fs.writeFileSync(
    join(sigstore, "index.js"),
    `exports.createVerifier = async (policy) => ({
      verify: (bundle) => globalThis.fixtureVerify(bundle, policy),
    });
    exports.verify = async (bundle, policy) => globalThis.fixtureVerify(bundle, policy);`,
  );
  fs.mkdirSync(join(cwd, "apps/cli"), { recursive: true });
  fs.writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({ name: "fixture", private: true, type: "module", workspaces: ["apps/*"] }),
  );
  fs.writeFileSync(
    join(cwd, "apps/cli/package.json"),
    JSON.stringify({ name: "@slashsuite/smokeslash", private: true, version: "0.1.0" }),
  );
  fs.writeFileSync(join(cwd, ".gitignore"), "node_modules/\n.nx/\n");
  run("git", "init", "-q", "-b", "main");
  run("git", "config", "user.email", "test@example.org");
  run("git", "config", "user.name", "Test");
  run("git", "remote", "add", "origin", "https://github.com/slashsuite/smokeslash.git");
  return run("node", "--input-type=module", "-e", setup + body);
}

const setup = `
import {execFileSync} from "node:child_process";
import {mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {dirname} from "node:path";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {changes,initial} from "./scripts/release-version-actions.ts";
import {inspect,publish} from "./scripts/release.ts";
import {prepareVerifier,provenance,published,readRegistry,sri} from "./scripts/release-propagation.ts";
globalThis.fetch = (url) => { throw Error("Unexpected network access: " + url) };
const git = (...args) => execFileSync("git",args,{encoding:"utf8"}).trim();
function commit(subject, file = "apps/cli/src/index.ts") {
  mkdirSync(dirname(file),{recursive:true});
  writeFileSync(file,subject);
  git("add","-A");
  git("commit","-qm",subject);
  return git("rev-parse","HEAD");
}
initial.sha = commit("feat!: before bootstrap");
const data = {"dist-tags":{latest:"0.1.0"},versions:{"0.1.0":{dist:{integrity:"sha512-iJ3fssPuF4U6q/C5avg/v2rsh2zjyK0TGec4fEkLNJ8JSRrhVgIgD/Z2qZaulPdRtF6KfM+3aNhKuxR/qP4iWg=="}}}};
const bytes = Buffer.from("tested bytes");
const tags = new Map();
let delivered, writes = 0, released = false;
function ship(version,sha) {
  data["dist-tags"].latest = version;
  data.versions[version] = {version};
  delivered = {sha,bytes};
}
const io = {
  registry: async () => data, tags: () => tags, current: async () => true,
  published: async () => delivered, released: async () => released, prepareVerifier,
  archive(version) {
    const path = version+".tgz";
    writeFileSync(path,bytes);
    return {path,bytes};
  },
  publish(path) {
    assert.deepEqual(readFileSync(path),bytes);
    writes++;
    ship(path.slice(0,-4),git("rev-parse","HEAD"));
  },
};
`;
