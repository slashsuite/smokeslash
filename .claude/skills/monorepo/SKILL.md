---
name: monorepo
description: Use when adding a workspace project, running checks, or changing moon tasks and project boundaries.
---

# Work in the SmokeSlash monorepo

## Find and run a task

From the repository root, run `bun install --frozen-lockfile` on a fresh checkout.
The full gate and `workspace-example:contract` also need the Node version in `.node-version`.
Use `bunx moon query projects --affected` as a starting point for local edits.
A clean checkout can return no projects, and consumers of a changed library can
be missing. Use [ARCHITECTURE.md](../../../ARCHITECTURE.md) as the project map
and search workspace `package.json` files for the changed package's name to find
consumers. For each changed project and its consumers, run `typecheck`, `lint`,
`test` and `build` wherever those tasks are defined.
For a change to `workspaces-engine` or `apps/workspace-example`, also run `bunx moon run workspace-example:contract`.

Look up the project ID in `.moon/workspace.yml`, then read its `moon.yml` and the matching files in
`.moon/tasks/`. Run `bunx moon run <project>:<task>`, for example
`bunx moon run scripts:test`. Append `--force` to bypass the cache.

Verify project tasks through moon, even for one test suite or lint pass.
Before opening a PR, run the full [gate](../../../AGENTS.md) below. Run
`check-workflows` and `format:check` exactly as shown. They run outside moon,
as do check-dashes and knip within the root lint script.

```bash
bun scripts/check-workflows.ts .github/workflows/*.yml
bun install --frozen-lockfile
bun run typecheck
bun run lint
bun run format:check
bun run test
bun run build
bun run test:workspaces
```

`test:workspaces` runs `workspace-example:contract`. It builds `workspaces-engine`, reruns the engine
tests on the compiled output under Node and Bun, then runs the example under both.

## Add a domain

Run `bun scripts/new-domain.ts <name>` from the root. Replace `<name>` with a
domain name such as `orders`. Use lowercase letters and digits with single
hyphens between words. The command creates the engine and its test, registers
`<name>-engine` in `.moon/workspace.yml`, then runs `bun install`.

If installation fails, fix the cause and run `bun install`. Do not rerun the
generator. It refuses to overwrite the domain it already created.

Replace the sample export and test with the domain rules and their tests.
As the command reminds you, add `<name>-engine` to the ARCHITECTURE.md map
and the AGENTS.md and README.md tables. Add other parts manually as needed.

- Add request handlers in `domains/orders/api` and pages in `domains/orders/ui`.
  Use the TypeScript package steps with `../../../` for paths back to the root.
  Declare the rules package in each consumer. Add the API and UI packages as
  `workspace:*` dependencies in `apps/web/package.json`. Mount their exports in
  `apps/web/src/routes/`. After installing dependencies, run `bunx moon run web:typecheck`
  to regenerate `apps/web/src/routeTree.gen.ts` and commit it with the routes.
  The app's `styles.css` already scans domain UI sources.

Run `bunx moon run <name>-engine:typecheck <name>-engine:lint <name>-engine:test`
with your domain name, then `bunx moon run scripts:lint`, then the full gate
above. Once the checks pass, commit the new engine, `.moon/workspace.yml`,
`bun.lock` and the documentation together.

## Check dependency direction

Run `bunx moon run scripts:lint` to check every registered project's manifest
and source imports. Shared packages cannot use domains or apps. Domains cannot
use apps. Engines can use other engines but cannot use domain APIs or UIs.
No other project may import or depend on `scripts`. This includes tests,
type-only imports and `devDependencies`. Use workspace package exports to cross
project boundaries. Relative imports must stay inside their project.

## Register each project

Add its ID and directory under `projects` in `.moon/workspace.yml` and create
`moon.yml` in the project directory. Root scripts pick up matching tasks from
all registered projects.
The web CI path filter only decides whether the web job runs.

Put application entry points in `apps/`. Reserve `packages/`
for TypeScript libraries that do not depend on any domain or app.
Update the AGENTS.md and README.md tables and the dependency map in ARCHITECTURE.md.
Record boundary changes and choices that constrain future work in
[docs/decisions/](../../../docs/decisions/README.md) in the same PR.

### Add a TypeScript package

1. Create `packages/parser/package.json` with a unique name, version, repository
   licence, `private: true`, module type and an export for `./src/index.ts`.
   Declare imports locally, including Vitest and Bun types as `catalog:` dev dependencies.
   The root package.json already includes `packages/*`. Consumers declare the package
   as `workspace:*`.
   For a domain UI package, export `./src/index.tsx` instead. Copy `tsconfig.json`
   and the dependencies from `domains/greetings/ui`, replacing the greetings
   engine dependency with your domain's engine.
2. Write the exported entry point and a test such as `test/parser.test.ts`.
   For the parser example, extend
   `../../tsconfig.base.json` in `tsconfig.json` and include src, test and vitest.config.ts.
   In `vitest.config.ts` use the threads pool, node environment, `test/**/*.test.ts`
   and `globalSetup: ["../../scripts/test-tmp-scope.ts"]` under `test`.
3. Set `tags: ["ts"]` in moon.yml. Only test is inherited. Define typecheck
   (tsc with the package tsconfig) and lint (type-aware oxlint with warnings denied,
   then scripts/check-slop.ts) with package paths and `runFromWorkspaceRoot: true`
   under each task's options. Define build locally if the package emits artifacts.
   Copy the typecheck and lint tasks from `scripts/moon.yml`, replacing the
   tsconfig path and both lint targets. Keep the check-slop script path unchanged.
   Remove `&& bun scripts/check-dependencies.ts` from the copied lint script
   and `cache: false` from its options. Keep `runFromWorkspaceRoot: true`.
   Leave out the scripts project's test override.
4. Run `bun install` and commit bun.lock. Run the project's typecheck, lint, test
   and any build through moon, then the full gate.

## Add a check

Define a task in the project's moon.yml or share it by tag in `.moon/tasks/`.
Include the files it reads in the task inputs, including shared configuration,
scripts and upstream sources. Exclude generated output from inputs.

Run a cacheable task twice and confirm the second run hits the cache. Change one
input, rerun without forcing and confirm the task executes. Revert the probe edit.

If an existing root script already runs the task (for example `:lint`), no wiring
change is needed. For a new gate step, add a root `package.json` script that runs
the moon task. Add a step in `.github/workflows/ci.yml` that only calls that script.
Copy an existing `gate.json` step, including its `env` block, and update `name`
and `run`. Keep the steps in CI order. Update the gate lists in this skill and
AGENTS.md in the same change.
