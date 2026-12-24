import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const workspacePath = ".moon/workspace.yml";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function projects(root: string) {
  const yaml: unknown = Bun.YAML.parse(readFileSync(join(root, workspacePath), "utf8"));
  if (!record(yaml) || !record(yaml.projects)) throw new Error("Missing workspace projects");
  return Object.entries(yaml.projects).map(([id, path]) => {
    if (typeof path !== "string") throw new Error("Expected a project directory for " + id);
    const file = join(path, "package.json");
    const manifest: unknown = !existsSync(join(root, file))
      ? { name: id }
      : JSON.parse(readFileSync(join(root, file), "utf8"));
    if (!record(manifest) || typeof manifest.name !== "string")
      throw new Error("Missing package name in " + file);
    return { id, path, file, name: manifest.name, manifest };
  });
}
