import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { bundleFromJSON, bundleToJSON } from "@sigstore/bundle";
import { createVerifier, verify, type BundleVerifier } from "sigstore";
import { z } from "zod";
import { packageName } from "./release-version-actions.ts";

export const repo = "slashsuite/smokeslash";
export const github = "https://api.github.com/repos/" + repo;
export const registry = "https://registry.npmjs.org";
export const ref = "refs/heads/main";
const predicate = "https://slsa.dev/provenance/v1";
export const hash = z.string().regex(/^[a-f0-9]{40}$/);
export const semver = z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
const manifest = z.object({
  name: z.literal(packageName),
  version: z.string(),
  dist: z.object({ integrity: z.string(), tarball: z.string() }),
});
const packument = z.object({
  "dist-tags": z.object({ latest: semver }),
  versions: z.record(z.string(), manifest),
});
export type Registry = z.infer<typeof packument>;

export function sri(bytes: Uint8Array) {
  return "sha512-" + createHash("sha512").update(bytes).digest("base64");
}

export async function get(url: string, missing = false, signal?: AbortSignal) {
  const headers = new Headers({ "Cache-Control": "no-cache" });
  if (url.startsWith(github + "/")) headers.set("Authorization", "Bearer " + process.env.GH_TOKEN);
  const response = await fetch(url, { headers, redirect: "error", signal: signal ?? null });
  if (!response.ok && !(missing && response.status === 404))
    throw new Error(url + ": " + response.status);
  if (response.status === 404) await response.body?.cancel();
  return response;
}

type Stage = "registry metadata" | "npm latest" | "registry archive" | "npm provenance";
type Read = <T>(stage: Stage, request: (signal?: AbortSignal) => Promise<T>) => Promise<T>;

class Pending extends Error {
  readonly stage: Stage;
  constructor(stage: Stage) {
    super(stage + " is not visible");
    this.stage = stage;
  }
}

export async function readRegistry(signal?: AbortSignal) {
  const response = await get(registry + "/@slashsuite%2fsmokeslash", !!signal, signal);
  if (response.status === 404) throw new Pending("registry metadata");
  return packument.parse(await response.json());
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

function verificationPolicy(sha: string) {
  return {
    certificateIssuer: "https://token.actions.githubusercontent.com",
    certificateIdentityURI:
      "^https://github\\.com/slashsuite/smokeslash/\\.github/workflows/release\\.yml@refs/heads/main$",
    certificateOIDs: { "1.3.6.1.4.1.57264.1.2": "push", "1.3.6.1.4.1.57264.1.3": sha },
  };
}

export function prepareVerifier(sha: string) {
  return createVerifier(verificationPolicy(sha));
}

type Expected = { sha: string; bytes: Buffer; read: Read; verifier: BundleVerifier };

export async function published(data: Registry, version: string, expected?: Expected) {
  const entry = data.versions[version];
  assert(entry && entry.version === version, "Conflicting npm version metadata for " + version);
  const url = registry + "/" + packageName + "/-/smokeslash-" + version + ".tgz";
  assert.equal(entry.dist.tarball, url, "Conflicting npm tarball URL");
  if (expected)
    assert.equal(entry.dist.integrity, sri(expected.bytes), "Conflicting npm archive integrity");
  const read: Read = expected?.read ?? ((_, request) => request());
  const bytes = await read("registry archive", async (signal) => {
    const response = await get(url, !!signal, signal);
    if (response.status === 404) throw new Pending("registry archive");
    const downloaded = Buffer.from(await response.arrayBuffer());
    assert.equal(sri(downloaded), entry.dist.integrity, "Registry archive integrity mismatch");
    if (expected)
      assert(expected.bytes.equals(downloaded), "Downloaded archive differs from tested bytes");
    return downloaded;
  });
  const sha = await read("npm provenance", async (signal) => {
    const response = await get(
      registry + "/-/npm/v1/attestations/@slashsuite%2fsmokeslash@" + version,
      !!signal,
      signal,
    );
    if (response.status === 404) throw new Pending("npm provenance");
    const { attestations } = z
      .object({
        attestations: z.array(z.object({ predicateType: z.string(), bundle: z.unknown() })),
      })
      .parse(await response.json());
    const matches = attestations.filter((a) => a.predicateType === predicate);
    if (expected) {
      if (matches.length === 0) throw new Pending("npm provenance");
      assert.equal(matches.length, 1, "Conflicting npm provenance attestations");
    }
    const bundle = bundleToJSON(bundleFromJSON(matches[0]?.bundle));
    assert(bundle.dsseEnvelope?.payloadType === "application/vnd.in-toto+json");
    const payload: unknown = JSON.parse(
      Buffer.from(bundle.dsseEnvelope.payload, "base64").toString(),
    );
    const source = provenance(payload, version, bytes);
    if (expected) {
      assert.equal(source, expected.sha, "Conflicting npm provenance source commit");
      expected.verifier.verify(bundle);
    } else {
      await verify(bundle, verificationPolicy(source));
    }
    return source;
  });
  return { sha, bytes };
}

const clock = {
  now: () => performance.now(),
  sleep: (ms: number) => setTimeout(ms),
  timeout: (ms: number) => AbortSignal.timeout(ms),
};

function checkRegistry(data: Registry, previous: Registry, version: string) {
  const latest = data["dist-tags"].latest;
  assert(
    latest === previous["dist-tags"].latest || latest === version,
    "Unexpected npm latest: " + latest,
  );
  for (const observed of Object.keys(data.versions))
    assert(
      observed === version || Object.hasOwn(previous.versions, observed),
      "Unexpected npm version: " + observed,
    );
  for (const [prior, entry] of Object.entries(previous.versions))
    assert.deepEqual(data.versions[prior], entry, "Conflicting npm metadata for " + prior);
  if (!data.versions[version]) throw new Pending("registry metadata");
  return latest;
}

export async function observePublication(
  io: { registry: typeof readRegistry; published: typeof published },
  previous: Registry,
  expected: Omit<Expected, "read"> & { version: string },
  time = clock,
) {
  const { version } = expected;
  const deadline = time.now() + 300_000;
  function exhausted(stage: Stage) {
    return new Error(
      "npm publish succeeded for " +
        version +
        " but verification timed out at " +
        stage +
        ". Rerun the Release workflow on current main after the registry converges to inspect and repair the publication.",
    );
  }
  const read: Read = async (stage, request) => {
    const remaining = deadline - time.now();
    if (remaining <= 0) throw exhausted(stage);
    const signal = time.timeout(Math.ceil(remaining));
    try {
      const result = await request(signal);
      if (time.now() >= deadline) throw exhausted(stage);
      return result;
    } catch (error) {
      if (signal.aborted) throw exhausted(stage);
      throw error;
    }
  };
  async function poll(): Promise<void> {
    try {
      const data = await read("registry metadata", io.registry);
      const latest = checkRegistry(data, previous, version);
      await io.published(data, version, { ...expected, read });
      if (latest !== version) throw new Pending("npm latest");
      return;
    } catch (error) {
      if (!(error instanceof Pending)) throw error;
      const remaining = deadline - time.now();
      if (remaining <= 0) throw exhausted(error.stage);
      await time.sleep(Math.min(5000, remaining));
      if (time.now() >= deadline) throw exhausted(error.stage);
    }
    return poll();
  }
  return poll();
}
