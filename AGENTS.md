# SmokeSlash

## The gate

Before the local gate, start disposable PostgreSQL 18 and export a superuser `SMOKESLASH_TEST_DATABASE_URL` as shown in the [adapter README](domains/workspaces/postgres/README.md#local-gate).

Run every step in [gate.json](gate.json) in order from the worktree root, including its environment settings and `bun run test:workspaces`. Verify project checks through moon. Fix failures without disabling checks. Keep the gate in sync with [CI](.github/workflows/ci.yml) and keep self-hosted jobs guarded.

For changes covered by the [CI apps job](.github/workflows/ci.yml), run `bunx moon run web:test-e2e`, `bunx moon run web:build --force`, then `bunx moon run web:check-worker` for the prebuilt Worker dry run.

## Working across projects

Follow the [monorepo skill](.claude/skills/monorepo/SKILL.md) to register projects, run checks and change tasks or boundaries. Put checks in moon tasks with accurate inputs and keep workflows for orchestration.

Start in the owning domain. Apps compose domain exports. Shared packages cannot depend on apps or domains. Update [ARCHITECTURE.md](ARCHITECTURE.md) when boundaries change. Record boundary changes and decisions that constrain future work in [docs/decisions/](docs/decisions/README.md) in the same PR.

Keep moon on the system toolchain without `.moon/toolchains.yml` and with `pipeline.installDependencies: false`. Declare dependencies in each importing package. Exclude generated files from formatting. Use [test temp setup](scripts/test-tmp-scope.ts) as global setup for new test projects and use `$TMPDIR` for scratch.

| Project | Path |
| --- | --- |
| `capture-api` | `domains/capture/api` |
| `capture-engine` | `domains/capture/engine` |
| `capture-postgres` | `domains/capture/postgres` |
| `capture-ui` | `domains/capture/ui` |
| `workspaces-engine` | `domains/workspaces/engine` |
| `workspaces-postgres` | `domains/workspaces/postgres` |
| `workspaces-ui` | `domains/workspaces/ui` |
| `workspace-example` | `apps/workspace-example` |
| `greetings-engine` | `domains/greetings/engine` |
| `cli` | `apps/cli` |
| `greetings-api` | `domains/greetings/api` |
| `greetings-ui` | `domains/greetings/ui` |
| `web` | `apps/web` |
| `scripts` | `scripts` |

## Invariants

The CLI exits 0 on success, 1 on non-usage failure and 2 on usage errors. TypeScript outside `scripts/` writes through `process.stdout` and `process.stderr` without `console`. Read secrets from the environment, never from the tree.

Give TODOs an issue reference. The lint gate forbids em and en dashes.

Compose UI from `@slashsuite/ui-react` and file reusable gaps upstream. Keep the Catppuccin credit in each `styles.css`.

## Landing

Branch from main, run the gate and rebase on `origin/main` before pushing and opening a PR. Never push to main. Use `<type>(<scope>): <subject>` for commits and the squash subject, with type `feat`, `fix`, `docs`, `chore`, `refactor`, `test`, `perf`, `build`, `ci`, `style` or `revert`. Stage by path or with `git add -A`. Omit AI attribution and Co-Authored-By trailers from commits and PRs.

Package publication runs through the [release workflow](.github/workflows/release.yml) on main. For release recovery and rollback, follow the [release decision](docs/decisions/0012-package-release.md).
