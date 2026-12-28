import { globSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { parseSync, Visitor } from "oxc-parser";
import { projects } from "./projects.ts";

function imports(file: string) {
  const names = new Set<string>();
  const { program, errors } = parseSync(file, readFileSync(file, "utf8"));
  if (errors.length) throw new Error(file + ": " + errors[0]?.message);
  new Visitor({
    TSImportType(node) {
      names.add(node.source.value);
    },
    ImportDeclaration(node) {
      names.add(node.source.value);
    },
    ExportNamedDeclaration(node) {
      if (node.source) names.add(node.source.value);
    },
    ExportAllDeclaration(node) {
      names.add(node.source.value);
    },
    ImportExpression({ source }) {
      if (source.type === "Literal" && typeof source.value === "string") names.add(source.value);
      if (source.type === "TemplateLiteral" && !source.expressions.length)
        names.add(source.quasis[0]?.value.cooked ?? "");
    },
    TSExternalModuleReference(node) {
      names.add(node.expression.value);
    },
    CallExpression({ callee, arguments: args }) {
      const arg = args[0];
      if (
        callee.type === "Identifier" &&
        callee.name === "require" &&
        arg?.type === "Literal" &&
        typeof arg.value === "string"
      )
        names.add(arg.value);
    },
  }).visit(program);
  return names;
}

function forbidden(from: string, to: string) {
  if (from === "scripts") return false;
  if (to === "scripts") return true;
  if (from.startsWith("packages/")) return /^(domains|apps)\//.test(to);
  if (from.startsWith("domains/"))
    return (
      to.startsWith("apps/") ||
      (from.endsWith("/engine") && /\/(api|ui)$/.test(to) && to.startsWith("domains/"))
    );
  return false;
}

const dependencyFields = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
  "bundleDependencies",
  "bundledDependencies",
];

type Project = ReturnType<typeof projects>[number];

function aliasTarget(spec: string, from: Project, all: Project[]) {
  const local = /^(?:file|link):(.+)$/.exec(spec)?.[1];
  if (local) return all.find((p) => relative(p.path, join(from.path, local)) === "")?.name;
  const alias = /^(?:workspace|npm):((?:@[^/]+\/)?[^@/]+)@/.exec(spec)?.[1];
  return alias;
}

function dependencies(project: Project, all: Project[]) {
  const names = new Set<string>();
  for (const field of dependencyFields) {
    const value = project.manifest[field];
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const name of value.filter((item: unknown): item is string => typeof item === "string"))
        names.add(name);
      continue;
    }
    for (const [name, spec] of Object.entries<unknown>({ ...value })) {
      names.add(name);
      const target = typeof spec === "string" && aliasTarget(spec, project, all);
      if (target) names.add(target);
    }
  }
  return names;
}

export function checkDependencies(root: string) {
  const all = projects(root);
  const errors: string[] = [];
  for (const project of all) {
    function check(file: string, name: string) {
      if (/^\.{1,2}(\/|$)/.test(name)) {
        const path = relative(project.path, join(dirname(file), name));
        if (path === ".." || path.startsWith(".." + sep))
          errors.push(file + ": " + project.id + " -> " + name + " leaves the project");
        return;
      }
      const target = all.find((p) => name === p.name || name.startsWith(p.name + "/"));
      if (target && forbidden(project.path, target.path))
        errors.push(file + ": " + project.id + " -> " + name + " (" + target.id + ")");
    }
    for (const name of dependencies(project, all)) check(project.file, name);
    for (const path of globSync("**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}", {
      cwd: join(root, project.path),
      exclude: [
        "**/node_modules/**",
        "**/dist/**",
        "**/.wrangler/**",
        "**/.cloudflare/**",
        "**/.tanstack/**",
      ],
    })) {
      const file = join(project.path, path);
      for (const name of imports(join(root, file))) check(file, name);
    }
  }
  return errors;
}
if (import.meta.main) {
  const errors = checkDependencies(".");
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  }
}
