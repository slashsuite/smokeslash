import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readObject(path: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  assert(isObject(value), path);
  return value;
}

const worker = ".cloudflare/output/v1/workers/default";
const config = readObject(join(worker, "worker.config.json"));
assert.equal(config["name"], "smokeslash-web");
assert.equal(config["compatibilityDate"], "2025-09-02");
assert.deepEqual(config["compatibilityFlags"], ["nodejs_compat"]);
assert.deepEqual(config["observability"], { enabled: true });
assert.equal(config["bindings"], undefined);
assert.equal(config["routes"], undefined);
const manifest = config["manifest"];
assert(manifest && typeof manifest === "object" && "mainModule" in manifest);
assert(typeof manifest.mainModule === "string");
const map = readObject(join(worker, "bundle", manifest.mainModule + ".map"));
assert.equal(map["version"], 3);
const mappings = map["mappings"];
assert(typeof mappings === "string" && mappings.length > 0);
const sources = map["sources"];
assert(
  Array.isArray(sources) &&
    sources.some((path: unknown) => typeof path === "string" && path.endsWith("/src/server.ts")),
);
