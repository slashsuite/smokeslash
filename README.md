# SmokeSlash

SmokeSlash, under the MIT License.

> **Status: alpha.** Changing fast. Expect breaking changes between versions.

## Layout

Start a feature in its own directory under `domains/`. See the [project map](ARCHITECTURE.md)
for dependency rules and the [monorepo skill](.claude/skills/monorepo/SKILL.md) for registration.

| Path | What it is |
| --- | --- |
| [`domains/capture/api`](domains/capture/api/README.md) | Offline Gmail, Calendar and WhatsApp providers and HTTP fake |
| [`domains/capture/engine`](domains/capture/engine/README.md) | Signed non-live request capture |
| [`domains/capture/ui`](domains/capture/ui/README.md) | Private capture viewer and local walkthrough |
| `domains/workspaces/engine` | Verified execution context |
| [`domains/workspaces/postgres`](domains/workspaces/postgres/README.md) | PostgreSQL workspace isolation |
| `domains/workspaces/ui` | Read-only React environment status |
| `apps/workspace-example` | Shared notes example |
| `domains/greetings/engine` | greeting rules in TypeScript |
| `apps/cli` | [SmokeSlash CLI and typed Bun modules](apps/cli/README.md) |
| `domains/greetings/api` | greeting request handler |
| `domains/greetings/ui` | greeting page |
| `apps/web` | the web app: TanStack Start on Cloudflare Workers |
| `packages/` | shared utilities independent of apps and domains |
| `scripts` | the repo checks |

## Develop

For tests, first [start PostgreSQL 18](domains/workspaces/postgres/README.md) and export `SMOKESLASH_TEST_DATABASE_URL`.

```bash
bun install
bun run smokeslash --version
bun run smokeslash greet Ada
bun run smokeslash verify
bun run smokeslash verify --example
bun run smokeslash verify --example --broken queue-propagation
bun run typecheck && bun run lint && bun run format:check && bun run test && bun run build
bun run test:workspaces
bun run test:e2e
```

See [`apps/cli/VERIFY.md`](apps/cli/VERIFY.md) for the `smokeslash verify` report model and
integration boundary. By default `smokeslash verify` is unconfigured and exits `1` until real
adapters are wired; `--example` runs against in-memory synthetic fixtures only (no production
claims), and `baseline-report-comparison` also fails whenever another check fails.

## Visual check

CI's `apps` job uploads the web app's PixelSlash shots (taken by the e2e) on every pull request,
which gets a PixelSlash status, and on every push to `main`, which becomes the baseline. To turn it
on, create a project on your PixelSlash server, issue its CI token, and add two repository secrets:
`PIXELSLASH_SERVER` (the server's URL) and `PIXELSLASH_TOKEN` (the token). Until then the step
skips with a notice and passes.

See [`AGENTS.md`](AGENTS.md) for the full gate and [`CONTRIBUTING.md`](CONTRIBUTING.md) for how to
send a change. [`GLOSSARY.md`](GLOSSARY.md) defines the domain words.

## Licence

MIT, see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).

## Package releases

A push to `main` runs the complete CI workflow before publication. Nx Release reads
Conventional Commits since the last verified release. While the major version is zero,
features, fixes and performance changes increment the patch version. Breaking changes
increment the minor version. Changes confined to the web app, workspace example or
greetings API and UI do not trigger a release.

Install the exact version from the [GitHub release](https://github.com/slashsuite/smokeslash/releases).
The CLI, session and menu types, public read-only status and scoped PostgreSQL API ship
in one archive. See the [Bun package guide](apps/cli/README.md) for subpaths and optional peers.
The private source manifest stays at `0.1.0`. Check the installed version with
`bunx smokeslash --version`.

To preview the next version and notes from a full checkout with tags, run
`bun install --frozen-lockfile` and `NX_DAEMON=false node scripts/release.ts --dry-run`
with Node 24. The preview uses local history. Only the release workflow verifies the
registry, tests the versioned archive and publishes it. Compare the tested SHA-512
integrity value in the workflow log with `npm view @slashsuite/smokeslash@<version> dist.integrity`
and verify the downloaded archive and npm provenance before adoption.

See [the release decision](docs/decisions/0012-package-release.md) for recovery and rollback.
