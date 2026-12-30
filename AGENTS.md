# SmokeSlash: repo conventions

This file is the operating agreement for contributors and agents working here: the gate, the landing
rule and the invariants. Keep it accurate.

## Working across projects

Follow the [monorepo skill](.claude/skills/monorepo/SKILL.md) to register projects and run tasks.
Run project checks through moon. Direct test and lint runs do not verify the gate.
Add checks as moon tasks with accurate inputs. Keep workflow files for orchestration.
Start in the owning domain. Apps compose domain exports. Shared packages must never depend on domains or apps.
Record boundary changes and choices that constrain future work in [docs/decisions/](docs/decisions/README.md) in the same PR.
Update [ARCHITECTURE.md](ARCHITECTURE.md) whenever a project boundary changes.

## The gate

Before running the local gate, start PostgreSQL 18 and export `SMOKESLASH_TEST_DATABASE_URL` as shown in the [adapter README](domains/workspaces/postgres/README.md). The tests require a disposable superuser connection.

A moon workspace (moon is pinned in the root `package.json`) on Bun workspaces.
`.moon/workspace.yml` lists the projects, `.moon/tasks/*.yml` holds shared inputs
and the Vitest `test` task for projects tagged `ts`. Each project has a `moon.yml`.
There is no toolchain file: every task runs on the system
toolchain, so moon never downloads Bun or runs `bun install`. Keep it that way (no
`.moon/toolchains.yml`, `pipeline.installDependencies: false`).

| Project | Path | What it is |
| --- | --- | --- |
| `capture-api` | `domains/capture/api` | Offline Gmail, Calendar and WhatsApp providers and HTTP fake |
| `capture-engine` | `domains/capture/engine` | Signed non-live request capture |
| `capture-postgres` | `domains/capture/postgres` | Shared PostgreSQL log for non-live capture |
| `capture-ui` | `domains/capture/ui` | Private inspection of non-live captures |
| `workspaces-engine` | `domains/workspaces/engine` | Verified execution context |
| `workspaces-postgres` | `domains/workspaces/postgres` | Bun SQL and Drizzle workspace store |
| `workspaces-ui` | `domains/workspaces/ui` | Read-only React environment status |
| `workspace-example` | `apps/workspace-example` | Shared notes example |
| `greetings-engine` | `domains/greetings/engine` | greeting rules in TypeScript |
| `cli` | `apps/cli` | the `smokeslash` bin: argv, stdout and exit codes, calls greetings-engine |
| `greetings-api` | `domains/greetings/api` | greeting request handler |
| `greetings-ui` | `domains/greetings/ui` | greeting page |
| `web` | `apps/web` | the web app: TanStack Start on Cloudflare Workers |
| `scripts` | `scripts` | the repo checks and their tests |

The `gate` job in `.github/workflows/ci.yml` runs these on GitHub-hosted runners (`ubuntu-latest`),
and a change is green when all of them pass **from the worktree**:

```bash
bun scripts/check-workflows.ts .github/workflows/*.yml   # no unguarded self-hosted job
bun install --frozen-lockfile     # a fresh worktree has no node_modules
bun run typecheck                 # moon run :typecheck  (tsc, strict)
bun run lint                      # moon run :lint, then check-dashes, then knip
bun run format:check              # oxfmt --check (`bun run format` fixes)
bun run test                      # moon run :test
bun run build                     # moon run :build
bun run test:workspaces
```

Run `bun run audit` to check npm advisories locally. The separate `audit.yml` workflow runs daily
at 05:37 UTC and on manual dispatch on main. Failures appear in Actions without blocking pull requests.

`gate.json` at the root lists the same steps as CI's `gate` job, in the same order, and `scripts/test/gate-json.test.ts` fails when the two differ.

The `apps` job runs when apps, domains, packages or shared configuration change: `bunx moon run web:test-e2e` (Playwright
against a local production build), then `bunx moon run web:build --force` and the deploy dry run
(`(cd apps/web && bunx cf deploy --dry-run --prebuilt)`, no Cloudflare
credentials needed). First time on a machine: `(cd apps/web && bunx playwright install
chromium-headless-shell)`. `ui-review.yml` checks the UI is built the UISlash way.

One project: `bunx moon run scripts:typecheck`. moon caches in `.moon/cache` (gitignored); add `--force` to
rerun a cached task. A shared moon remote cache sits behind a bearer token read from
`MOON_REMOTE_TOKEN`; unset, moon warns about a 401 and runs on the local cache, so CI passes with no
secret. Lint rules are all errors; fix the code, do not disable a rule. `.oxlintrc.json` is the one shared
preset: the `correctness`, `suspicious` and `perf` categories plus the type-aware
`typescript/no-unsafe-*` rules, so a value typed `any` (`JSON.parse`, say) is narrowed from
`unknown` before use. knip (`knip.json`) fails on an unused file, export or dependency. A TODO carries an issue:
`TODO(#123)`.

`bunfig.toml` sets `[install] linker = "isolated"`: a package sees its own declared dependencies and
the root's, not another package's. Declare what a package imports in that package's `package.json`.

**Generated files are not formatted.** Anything a tool writes is excluded in `.oxfmtrc.json`'s
`ignorePatterns`. `**/*.md` is ignored too.

**/tmp is a quota'd tmpfs; do not fill it.** Every test run goes through `scripts/test-tmp-scope.ts`
(a Vitest and Playwright `globalSetup`), which gives it a fresh `TMPDIR` and removes it after. A new
project's `vitest.config.ts` lists the same `globalSetup`. Scratch goes under `$TMPDIR`, never a
hardcoded `/tmp`.

## Verify

How an agent proves the product works the way a user does. Fill this in as the product grows.

- Launch: <!-- the command that starts it -->
- Healthy: <!-- what shows it is up -->
- Drive: <!-- the user flows to run, and how -->
- Proof: <!-- what to capture -->
- Clean up: <!-- what to stop or remove -->

## Landing

- Code changes land through pull requests; nobody pushes to `main`. Branch, gate, rebase on
  `origin/main`, push, open the PR.
- Commit subjects are Conventional Commits: `<type>(<scope>): <subject>`, with type one of `feat fix
  docs chore refactor test perf build ci style revert`. The squash keeps the subject.
- Stage files by name or `git add -A`; never `git commit -am` (it drops new files).
- No `Co-Authored-By` trailer and no AI attribution line, in a commit or a pull request.
- No em dash or en dash anywhere (`scripts/check-dashes.ts` fails the lint on one).

## Invariants

1. **Exit codes are a contract.** `smokeslash` exits 0 on success, 1 when the run failed for a
   reason that is not usage, 2 on a usage error.
2. **The TypeScript code writes through `process.stdout` / `process.stderr`**, not `console` (the
   lint bans it outside `scripts/`).
3. **A secret is read from the environment, never from the tree.**
4. **UI is composed from `@slashsuite/ui-react`.** A custom style or component is a flag, not a fix; a
   reusable gap is filed against the UISlash repo. Keep the Catppuccin credit comment in each
   `styles.css`.
