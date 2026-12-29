import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import type JsVersionActions from "@nx/js/src/release/version-actions";
import { ReleaseClient } from "nx/release";
import type Renderer from "nx/release/changelog-renderer";
import type { ChangelogChange } from "nx/release/changelog-renderer";
import { DEFAULT_CONVENTIONAL_COMMITS_CONFIG as defaults } from "nx/src/command-line/release/config/conventional-commits";
import { deepMergeJson } from "nx/src/command-line/release/config/deep-merge-json";
import { getGitDiff, parseCommits } from "nx/src/command-line/release/utils/git";
import {
  deriveNewSemverVersion,
  determineSemverChange,
  SemverSpecifierType,
} from "nx/src/command-line/release/utils/semver";
import { readNxJson } from "nx/src/config/configuration";

// Nx loads these CommonJS classes from ESM.
const require = createRequire(import.meta.url);
const js: unknown = require("@nx/js/src/release/version-actions");
const renderer: unknown = require("nx/release/changelog-renderer");
function hasClass(value: unknown): value is { default: unknown } {
  return (
    typeof value === "object" &&
    value !== null &&
    "default" in value &&
    typeof value.default === "function"
  );
}
function isActions(value: unknown): value is { default: typeof JsVersionActions } {
  return hasClass(value);
}
function isRenderer(value: unknown): value is { default: typeof Renderer } {
  return hasClass(value);
}
assert(isActions(js) && isRenderer(renderer));
const DefaultRenderer = renderer.default;
export default js.default;

export async function afterAllProjectsVersioned(cwd: string, { dryRun }: { dryRun?: boolean }) {
  if (!dryRun)
    execFileSync("bun", ["install", "--lockfile-only", "--ignore-scripts"], {
      cwd,
      stdio: "inherit",
    });
  return { changedFiles: ["bun.lock"], deletedFiles: [] };
}

export const initial = {
  version: "0.1.0",
  sha: "5178fa62158a0e5fae479fa939afa73e5ce3edd3",
};
export const packageName = "@slashsuite/smokeslash";

// The packer flattens these projects into the CLI. Nx project changelogs alone
// would miss domain-only changes, and a workspace changelog would include web.
const inputs = [
  "apps/cli/",
  "domains/greetings/engine/",
  "domains/workspaces/engine/",
  "domains/workspaces/ui/",
  "domains/workspaces/postgres/",
  "domains/capture/engine/",
  "domains/capture/api/",
  "LICENSE",
  "NOTICE",
  "tsconfig.base.json",
  "package.json",
  "bunfig.toml",
  ".tool-versions",
  ".node-version",
];

function packaged(files: string[]) {
  // A lock refresh accompanying only an unpackaged workspace belongs to it.
  // A standalone lock refresh is a shared build input.
  const paths = files.filter((path) => path !== "bun.lock");
  if (paths.length === 0) return files.includes("bun.lock");
  return paths.some((path) =>
    inputs.some((input) => (input.endsWith("/") ? path.startsWith(input) : path === input)),
  );
}

type Point = typeof initial;
export async function changes(base: Point, sha: string) {
  if (base.sha === sha) return undefined;
  const commits = parseCommits(await getGitDiff(base.sha, sha)).filter((commit) =>
    packaged(commit.affectedFiles),
  );
  const release = readNxJson().release;
  assert(release?.conventionalCommits && release.version);
  const { useCommitScope, types } = release.conventionalCommits;
  assert(useCommitScope === false && types);
  const options = deepMergeJson(structuredClone(defaults), { useCommitScope, types });
  const bump = determineSemverChange(
    new Map([[packageName, commits.map((commit) => ({ commit, isProjectScopedCommit: true }))]]),
    options,
  ).get(packageName);
  if (!bump) return undefined;
  const specifier = SemverSpecifierType[bump];
  const hashes = new Set(commits.map((commit) => commit.shortHash));
  class ArchiveRenderer extends DefaultRenderer {
    protected override filterChanges(list: ChangelogChange[]) {
      return list.filter((change) => change.shortHash && hashes.has(change.shortHash));
    }
  }
  const nx = new ReleaseClient({
    changelog: { workspaceChangelog: { renderer: ArchiveRenderer } },
  });
  return {
    specifier,
    version: deriveNewSemverVersion(base.version, specifier, undefined, release.version),
    async notes(version: string, dryRun: boolean) {
      const result = await nx.releaseChangelog({
        version,
        firstRelease: base.version === initial.version,
        from: base.sha,
        to: sha,
        dryRun,
        stageChanges: false,
      });
      const notes = result.workspaceChangelog?.contents;
      assert(notes, "Missing Nx changelog");
      return notes;
    },
    async prepare(dryRun: boolean) {
      const result = await nx.releaseVersion({
        specifier,
        firstRelease: base.version === initial.version,
        dryRun,
        stageChanges: false,
      });
      assert.equal(result.projectsVersionData[packageName]?.currentVersion, base.version);
      assert.equal(result.workspaceVersion, this.version);
      return this.notes(this.version, dryRun);
    },
  };
}
