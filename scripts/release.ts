import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { bundleFromJSON, bundleToJSON } from "@sigstore/bundle";
import { verify } from "sigstore";
import { z } from "zod";
import { changes, initial, packageName } from "./release-version-actions.ts";

const repo = "slashsuite/smokeslash";
const github = "https://api.github.com/repos/" + repo;
const registry = "https://registry.npmjs.org";
const ref = "refs/heads/main";
const predicate = "https://slsa.dev/provenance/v1";
const hash = z.string().regex(/^[a-f0-9]{40}$/);
const semver = z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
const manifest = z.object({
  name: z.literal(packageName),
  version: z.string(),
  dist: z.object({ integrity: z.string(), tarball: z.string() }),
});
const packument = z.object({
  "dist-tags": z.object({ latest: semver }),
  versions: z.record(z.string(), manifest),
});
type Registry = z.infer<typeof packument>;
const bootstrapIntegrity =
  "sha512-iJ3fssPuF4U6q/C5avg/v2rsh2zjyK0TGec4fEkLNJ8JSRrhVgIgD/Z2qZaulPdRtF6KfM+3aNhKuxR/qP4iWg==";
const stageIntegrity =
  "sha512-kuHnYbyOMOzdMr2K1r78823R6h7cuvNeONAb/KT299pC6aK7l+kvspWDkh1pyAa91+cYpmhLlmAKFhYyEDLgrQ==";

function git(...args: string[]) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}
function sri(bytes: Uint8Array) {
  return "sha512-" + createHash("sha512").update(bytes).digest("base64");
}

async function get(url: string, missing = false) {
  const headers = new Headers({ "Cache-Control": "no-cache" });
  if (url.startsWith(github + "/")) headers.set("Authorization", "Bearer " + process.env.GH_TOKEN);
  const response = await fetch(url, { headers, redirect: "error" });
  if (!response.ok && !(missing && response.status === 404))
    throw new Error(url + ": " + response.status);
  return response;
}

export function provenance(payload: unknown, version: string, bytes: Uint8Array) {
  const workflow = z.object({
    ref: z.literal(ref),
    repository: z.literal("https://github.com/" + repo),
    path: z.literal(".github/workflows/release.yml"),
  });
  const source = z.object({
    uri: z.literal("git+https://github.com/" + repo + "@" + ref),
    digest: z.object({ gitCommit: hash }),
  });
  const build = z.object({
    externalParameters: z.object({ workflow }),
    resolvedDependencies: z.tuple([source]),
  });
  const subject = z.object({
    name: z.literal("pkg:npm/%40slashsuite/smokeslash@" + version),
    digest: z.object({ sha512: z.literal(createHash("sha512").update(bytes).digest("hex")) }),
  });
  const statement = z
    .object({
      _type: z.literal("https://in-toto.io/Statement/v1"),
      predicateType: z.literal(predicate),
      subject: z.tuple([subject]),
      predicate: z.object({ buildDefinition: build }),
    })
    .parse(payload);
  return statement.predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit;
}

async function published(data: Registry, version: string) {
  const entry = data.versions[version];
  assert(entry && entry.version === version);
  const url = registry + "/" + packageName + "/-/smokeslash-" + version + ".tgz";
  assert.equal(entry.dist.tarball, url);
  const bytes = Buffer.from(await (await get(url)).arrayBuffer());
  assert.equal(sri(bytes), entry.dist.integrity, "Registry archive integrity mismatch");
  const response = await get(
    registry + "/-/npm/v1/attestations/@slashsuite%2fsmokeslash@" + version,
  );
  const { attestations } = z
    .object({
      attestations: z.array(z.object({ predicateType: z.string(), bundle: z.unknown() })),
    })
    .parse(await response.json());
  const bundle = bundleToJSON(
    bundleFromJSON(attestations.find((a) => a.predicateType === predicate)?.bundle),
  );
  assert(bundle.dsseEnvelope?.payloadType === "application/vnd.in-toto+json");
  const payload: unknown = JSON.parse(
    Buffer.from(bundle.dsseEnvelope.payload, "base64").toString(),
  );
  const sha = provenance(payload, version, bytes);
  await verify(bundle, {
    certificateIssuer: "https://token.actions.githubusercontent.com",
    certificateIdentityURI:
      "^https://github\\.com/slashsuite/smokeslash/\\.github/workflows/release\\.yml@refs/heads/main$",
    certificateOIDs: { "1.3.6.1.4.1.57264.1.2": "push", "1.3.6.1.4.1.57264.1.3": sha },
  });
  return { sha, bytes };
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
  async registry() {
    return packument.parse(await (await get(registry + "/@slashsuite%2fsmokeslash")).json());
  },
  async released(version: string) {
    return (await get(github + "/releases/tags/v" + version, true)).ok;
  },
  published,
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

export async function inspect(io = remote) {
  const data = await io.registry();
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

// Registry reads can lag a successful write. Never retry the publish command.
async function readPublished(io: typeof remote, version: string, retries = 5): Promise<Registry> {
  const data = await io.registry();
  if (data.versions[version] || retries === 0) return data;
  await setTimeout(5000);
  return readPublished(io, version, retries - 1);
}

export async function publish(sha: string, io = remote) {
  if (!(await io.current(sha))) return undefined;
  const { base, repair } = await inspect(io);
  assert(!repair, "Reconcile the previous release before publishing");
  const plan = await changes(base, sha);
  if (!plan) return undefined;
  const notes = await plan.prepare(false);
  const { path, bytes } = io.archive(plan.version);
  const check = await inspect(io);
  assert.deepEqual(check, { base }, "Release history changed during testing");
  if (!(await io.current(sha))) return undefined;
  assert(bytes.equals(readFileSync(path)), "Tested archive changed before publication");
  io.publish(path);
  const data = await readPublished(io, plan.version);
  assert.equal(data["dist-tags"].latest, plan.version);
  const proof = await io.published(data, plan.version);
  assert.equal(proof.sha, sha);
  assert(bytes.equals(proof.bytes), "Downloaded archive differs from tested bytes");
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
