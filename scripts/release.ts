import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  get,
  github,
  hash,
  observePublication,
  prepareVerifier,
  published,
  readRegistry,
  ref,
  registry,
  repo,
  semver,
  sri,
  type Registry,
} from "./release-propagation.ts";
import { changes, initial } from "./release-version-actions.ts";

const bootstrapIntegrity =
  "sha512-iJ3fssPuF4U6q/C5avg/v2rsh2zjyK0TGec4fEkLNJ8JSRrhVgIgD/Z2qZaulPdRtF6KfM+3aNhKuxR/qP4iWg==";
const stageIntegrity =
  "sha512-kuHnYbyOMOzdMr2K1r78823R6h7cuvNeONAb/KT299pC6aK7l+kvspWDkh1pyAa91+cYpmhLlmAKFhYyEDLgrQ==";

function git(...args: string[]) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}
function archive(version: string) {
  const directory = z.string().min(1).parse(process.env.SMOKESLASH_PACK_DIR);
  mkdirSync(directory);
  execFileSync("bun", ["install", "--frozen-lockfile"], { stdio: "inherit" });
  const log = execFileSync("bunx", ["moon", "run", "cli:test", "--force"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  process.stdout.write(log);
  const name = "slashsuite-smokeslash-" + version + ".tgz";
  assert.deepEqual(readdirSync(directory), [name], "Expected one tested archive");
  const path = join(directory, name);
  const bytes = readFileSync(path);
  assert(log.includes(" files " + sri(bytes)), "Archive differs from the consumer test digest");
  return { path, bytes };
}

const remote = {
  async current(sha: string) {
    const response = await get(github + "/git/ref/heads/main");
    const head = z.object({ object: z.object({ sha: hash }) }).parse(await response.json());
    if (sha === head.object.sha) return true;
    process.stdout.write("Stale main push, skipping " + sha + "\n");
    return false;
  },
  registry: readRegistry,
  async released(version: string) {
    return (await get(github + "/releases/tags/v" + version, true)).ok;
  },
  published,
  prepareVerifier,
  archive,
  publish(path: string) {
    execFileSync(
      "npm",
      [
        "publish",
        path,
        "--access",
        "public",
        "--provenance",
        "--ignore-scripts",
        "--registry",
        registry,
      ],
      { stdio: "inherit" },
    );
  },
  tags() {
    const local = git("show-ref", "--head", "--heads", "--tags")
      .split("\n")
      .filter((line) => line.includes(" refs/tags/v"))
      .map((line) => line.replace(" ", "\t"));
    const live = git("ls-remote", "--refs", "origin", "refs/tags/v*").split("\n").filter(Boolean);
    assert.deepEqual(live.toSorted(), local.toSorted(), "Release tags changed since checkout");
    return new Map(
      local.map((line) => {
        const [sha, version] = line.split("\trefs/tags/v");
        return [semver.parse(version), hash.parse(sha)];
      }),
    );
  },
};

function history(data: Registry, tags: Map<string, string>) {
  const versions = data.versions;
  assert.equal(versions[initial.version]?.dist.integrity, bootstrapIntegrity);
  if (versions["0.0.0-stage"]) assert.equal(versions["0.0.0-stage"].dist.integrity, stageIntegrity);
  const entries = Object.keys(versions)
    .filter((v) => v !== "0.0.0-stage")
    .map((v) => semver.parse(v))
    .toSorted((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const latest = data["dist-tags"].latest;
  assert.equal(entries[0], initial.version);
  assert.equal(entries.at(-1), latest, "Unexpected npm latest");
  const missing = latest !== initial.version && !tags.has(latest);
  const expected = entries.slice(1, missing ? -1 : undefined);
  assert.deepEqual(new Set(tags.keys()), new Set(expected), "Registry and release tags disagree");
  return { latest, previous: entries.at(-2), missing };
}

async function verified(
  data: Registry,
  version: string,
  tags: Map<string, string>,
  io: typeof remote,
) {
  if (version === initial.version) return initial;
  const { sha } = await io.published(data, version);
  if (tags.has(version)) assert.equal(tags.get(version), sha, "Tag conflicts with npm provenance");
  git("merge-base", "--is-ancestor", sha, "HEAD");
  return { sha, version };
}

async function inspectRegistry(data: Registry, io: typeof remote) {
  const tags = io.tags();
  const { latest, previous, missing } = history(data, tags);
  const base = await verified(data, latest, tags, io);
  if (latest === initial.version) {
    git("merge-base", "--is-ancestor", initial.sha, "HEAD");
    return { base };
  }
  const released = await io.released(latest);
  if (!missing && released) return { base };
  assert(!released && previous, "Release exists without a matching tag");
  const prior = await verified(data, previous, tags, io);
  git("merge-base", "--is-ancestor", prior.sha, base.sha);
  const plan = await changes(prior, base.sha);
  assert(plan && plan.version === latest, "Unexpected published version");
  const notes = await plan.notes(latest, true);
  return { base, repair: { tag: "v" + latest, sha: base.sha, notes, createTag: missing } };
}

export async function inspect(io = remote) {
  return inspectRegistry(await io.registry(), io);
}

export async function publish(
  sha: string,
  io = remote,
  time?: Parameters<typeof observePublication>[3],
) {
  if (!(await io.current(sha))) return undefined;
  const { base, repair } = await inspect(io);
  assert(!repair, "Reconcile the previous release before publishing");
  const plan = await changes(base, sha);
  if (!plan) return undefined;
  const notes = await plan.prepare(false);
  const { path, bytes } = io.archive(plan.version);
  const previous = await io.registry();
  const check = await inspectRegistry(previous, io);
  assert.deepEqual(check, { base }, "Release history changed during testing");
  // Fetch Sigstore trust material before publishing so verification needs no network after the write.
  const verifier = await io.prepareVerifier(sha);
  if (!(await io.current(sha))) return undefined;
  assert(bytes.equals(readFileSync(path)), "Tested archive changed before publication");
  const snapshot = structuredClone(previous);
  io.publish(path);
  await observePublication(io, snapshot, { version: plan.version, sha, bytes, verifier }, time);
  return { tag: "v" + plan.version, sha, notes, createTag: true };
}

async function main(command: string | undefined) {
  const sha = git("rev-parse", "HEAD");
  if (command === "--dry-run") {
    const tag = git("tag", "--merged", "HEAD", "--sort=-v:refname", "-l", "v*").split("\n")[0];
    const base = tag
      ? { sha: git("rev-parse", "refs/tags/" + tag), version: semver.parse(tag.slice(1)) }
      : initial;
    git("merge-base", "--is-ancestor", base.sha, sha);
    await (await changes(base, sha))?.prepare(true);
    return;
  }
  assert.equal(process.env.GITHUB_REPOSITORY, repo);
  assert.equal(process.env.GITHUB_EVENT_NAME, "push");
  assert.equal(process.env.GITHUB_REF, ref);
  assert.equal(process.env.GITHUB_SHA, sha);
  const output = z.string().min(1).parse(process.env.GITHUB_OUTPUT);
  if (command === "inspect") {
    if (!(await remote.current(sha))) return;
    const { repair } = await inspect();
    if (repair) appendFileSync(output, "release=" + JSON.stringify(repair) + "\n");
    appendFileSync(output, "current=true\n");
    return;
  }
  assert.equal(command, "publish");
  const result = await publish(sha);
  if (result) appendFileSync(output, "release=" + JSON.stringify(result) + "\n");
}

if (import.meta.main) await main(process.argv[2]);
