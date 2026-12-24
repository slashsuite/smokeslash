import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { projects, workspacePath } from "./projects.ts";

function generate(name: string) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))
    throw new Error("Use lowercase letters, digits and single hyphens between words");
  const domain = "domains/" + name;
  const path = domain + "/engine";
  const id = name + "-engine";
  const all = projects(".");
  const source = all.find((p) => p.path === "domains/greetings/engine");
  if (!source || !source.name.endsWith("-greetings"))
    throw new Error("Missing greetings engine package");
  const packageName = source.name.replace(/-greetings$/, "-" + name);
  if (existsSync(domain) || all.some((p) => p.id === id || p.name === packageName))
    throw new Error("Domain, project or package already exists: " + name);
  const workspace = readFileSync(workspacePath, "utf8");
  const registered = workspace.replace(/^projects:$/m, "$&\n  " + id + ': "' + path + '"');
  if (registered === workspace) throw new Error("Cannot locate projects in " + workspacePath);
  if (typeof source.manifest.license !== "string") throw new Error("Missing engine licence");
  const { license } = source.manifest;
  const pkg = {
    name: packageName,
    version: "0.0.0",
    private: true,
    license,
    type: "module",
    exports: { ".": "./src/index.ts" },
    devDependencies: { "@types/bun": "catalog:", vitest: "catalog:" },
  };
  mkdirSync(domain);
  mkdirSync(path + "/src", { recursive: true });
  mkdirSync(path + "/test");
  writeFileSync(path + "/package.json", JSON.stringify(pkg, null, 2) + "\n");
  for (const file of ["tsconfig.json", "vitest.config.ts"])
    copyFileSync(source.path + "/" + file, path + "/" + file);
  writeFileSync(
    path + "/moon.yml",
    readFileSync(source.path + "/moon.yml", "utf8").replaceAll(source.path, path),
  );
  writeFileSync(path + "/src/index.ts", 'export const domain = "' + name + '";\n');
  writeFileSync(
    path + "/test/domain.test.ts",
    `import { expect, it } from "vitest";
import { domain } from "../src/index.ts";

it("identifies the domain", () => {
  expect(domain).toBe("${name}");
});
`,
  );
  writeFileSync(workspacePath, registered);
  const install = Bun.spawnSync(["bun", "install"], { stdout: "inherit", stderr: "inherit" });
  if (install.exitCode !== 0) throw new Error("Run bun install to finish updating bun.lock");
  console.log("Add " + id + " to the ARCHITECTURE.md map and the AGENTS.md and README.md tables.");
}
try {
  if (process.argv.length !== 3) throw new Error("usage: bun scripts/new-domain.ts <name>");
  generate(process.argv[2] ?? "");
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
