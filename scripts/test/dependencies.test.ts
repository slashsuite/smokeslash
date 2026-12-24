import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { checkDependencies } from "../check-dependencies.ts";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "edges-"));
  const projects = {
    lib: "packages/lib",
    native: "apps/native",
    app: "apps/tool",
    one: "domains/one/engine",
    two: "domains/two/engine",
    api: "domains/two/api",
    ui: "domains/two/ui",
    scripts: "scripts",
  };
  mkdirSync(join(root, ".moon"));
  writeFileSync(join(root, ".moon/workspace.yml"), JSON.stringify({ projects }));
  for (const [name, path] of Object.entries(projects)) {
    mkdirSync(join(root, path, "src"), { recursive: true });
    if (name !== "scripts" && name !== "native")
      writeFileSync(join(root, path, "package.json"), JSON.stringify({ name }));
  }
  return root;
}

it.each([
  ["packages/lib", 'import type { X } from "one";', "one"],
  ["packages/lib", 'export * from "app";', "app"],
  ["packages/lib", 'import "native";', "native"],
  ["domains/one/engine", 'export {x} from "app/sub";', "app/sub"],
  ["domains/one/engine", 'import("api");', "api"],
  ["domains/one/engine", 'type X = import("ui").X;', "ui"],
  ["apps/tool", 'import "scripts/check";', "scripts/check"],
  ["apps/tool", 'import "../../other";', "../../other"],
])("reports %s importing %s", (path, source, name) => {
  const root = fixture();
  const file = path + "/src/index.ts";
  writeFileSync(join(root, file), source);
  const errors = checkDependencies(root);
  expect(errors).toHaveLength(1);
  expect(errors[0]).toContain(file);
  expect(errors[0]).toContain("-> " + name);
});

it("allows engines to use other engines and local files", () => {
  const root = fixture();
  writeFileSync(join(root, "domains/one/engine/src/index.ts"), 'import "two"; import "./local";');
  expect(checkDependencies(root)).toEqual([]);
});

it.each([
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
  "bundledDependencies",
  "bundleDependencies",
])("checks %s", (key) => {
  const root = fixture();
  writeFileSync(
    join(root, "packages/lib/package.json"),
    JSON.stringify({
      name: "lib",
      [key]: key.startsWith("bundle") ? ["one"] : { one: "workspace:*" },
    }),
  );
  expect(checkDependencies(root)).toEqual(["packages/lib/package.json: lib -> one (one)"]);
});

it.each(["file:../../two/api", "link:../../two/api", "workspace:api@*"])(
  "checks aliased dependencies (%s)",
  (spec) => {
    const root = fixture();
    writeFileSync(
      join(root, "domains/one/engine/package.json"),
      JSON.stringify({ name: "one", dependencies: { alias: spec } }),
    );
    expect(checkDependencies(root)).toEqual(["domains/one/engine/package.json: one -> api (api)"]);
  },
);
