import { copyFileSync, writeFileSync, readFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import manifest from "./package.json";

import distribution from "./publish.json";
import config from "./tsconfig.package.json";
import { realpathSync } from "node:fs";

// Only compile the domain public entry points, even if a private layout changes.
const entries = [
  require.resolve("@slashsuite/smokeslash-workspaces"),
  require.resolve("@slashsuite/smokeslash-workspaces-postgres"),
  require.resolve("@slashsuite/smokeslash-workspaces-ui"),
  require.resolve("@slashsuite/smokeslash-capture"),
  require.resolve("@slashsuite/smokeslash-capture-api"),
];
for (const entry of entries) {
  if (!config.files.some((file) => realpathSync(file) === entry))
    throw new Error("Unexpected public entry: " + entry);
}

// Keep a single ESM graph, including in declarations.
for (const file of new Bun.Glob("dist/**/*.ts").scanSync(".")) {
  rewrite(file);
}
for (const file of new Bun.Glob("dist/domains/**/*.js").scanSync(".")) {
  rewrite(file);
}
function rewrite(file: string) {
  const source = readFileSync(file, "utf8");
  writeFileSync(
    file,
    source
      .replace(
        /"@slashsuite\/smokeslash-(workspaces|capture)"/g,
        (_, domain: string) =>
          `"${relative(dirname(file), `dist/domains/${domain}/engine/src/index.js`)}"`,
      )
      .replace(/(from "\.[^"]+)\.ts"/g, '$1.js"'),
  );
}
copyFileSync("../../domains/workspaces/postgres/lifecycle.sql", "dist/lifecycle.sql");
for (const file of ["LICENSE", "NOTICE"]) copyFileSync("../../" + file, "dist/" + file);
copyFileSync("README.md", "dist/README.md");
const { scripts: _scripts, devDependencies: _deps, private: _private, ...published } = manifest;
writeFileSync("dist/package.json", JSON.stringify({ ...published, ...distribution }, null, 2));
