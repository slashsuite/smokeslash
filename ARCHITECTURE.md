# SmokeSlash project map

Start with the business capability. Each directory under `domains/` owns one
capability, including its rules and the interfaces that expose them. Add only the
parts a feature needs. The first example is `domains/greetings/`.

## Workspaces

- `capture-api` in `domains/capture/api` implements offline capture providers on `capture-engine` (Gmail `users.messages.send`, Calendar event `create`, `update`, and `cancel`, WhatsApp text, template and media sends) and exposes an in-process HTTP fake with synthetic credentials.
- `capture-engine` in `domains/capture/engine` uses `workspaces-engine` for signed non-live intake and inspection. Providers run in process. See [decision 0004](docs/decisions/0004-capture.md).
- `capture-postgres` in `domains/capture/postgres` implements the `capture-engine` store on scoped `workspaces-postgres` transactions. A separate cleanup connection can delete entries and read only metadata. See [decision 0013](docs/decisions/0013-capture-postgres.md).
- `web` mounts `capture-ui` in `domains/capture/ui` at /captures. Its local Vite host signs synthetic intake and supplies verified contexts to the server projection. Only the host uses the capture and workspace engines at runtime. See [decision 0014](docs/decisions/0014-capture-viewer.md).
- `workspace-example` in `apps/workspace-example` uses `workspaces-engine` in `domains/workspaces/engine` for shared notes. The engine depends only on Web APIs.
- `workspaces-postgres` in `domains/workspaces/postgres` implements the engine store with Drizzle and Bun SQL. Hosts own migrations. The [full store](docs/decisions/0003-postgres.md) takes record callbacks and a separate admin pool. The [application adapter](docs/decisions/0011-runtime-transactions.md) supplies membership and session checks to the engine issuer and runs typed Drizzle transactions with only the application pool.
- `web` uses `workspaces-ui` in `domains/workspaces/ui` for the /workspaces sample. The UI takes plain state and depends on React and UISlash, with no engine or server imports.
- The local web fixture uses `workspaces-engine` in Vite middleware for synthetic staff sessions. See [decision 0010](docs/decisions/0010-staff-menu.md).

## Greetings

- `greetings-engine` in `engine` formats a greeting without any app or network dependency.
- `cli` in `apps/cli` parses arguments, calls `greetings-engine` and handles terminal I/O and exit codes.
  Its `@slashsuite/smokeslash/verify` entry point exports typed adapters and release verification for Bun hosts that supply their own evidence. See [decision 0006](docs/decisions/0006-host-verification.md).
  The CLI distribution also exposes the workspace engine, PostgreSQL adapter and SQL, read-only UI, capture engine and offline API. See [decision 0007](docs/decisions/0007-bun-package.md).
- `greetings-api` in `api/` reads the HTTP request, calls `greetings-engine` and returns JSON.
- `greetings-ui` in `ui/` renders the page using `greetings-engine`. It needs no HTTP round trip.
- `web` in `apps/web` provides the shell and routes. It mounts the public UI at
  `/` and the API at `GET /api/greetings?name=Ada`. Keep server code out of the UI.

## Dependency rules

Apps compose domains through public exports. Put new rules in the owning domain
and keep its engine independent of transport, storage and presentation. A domain
must work without importing an app. Use `packages/` for code that can be reused
without knowing any domain. A shared package may depend on other shared packages
but must never import a domain or app, even indirectly.

The `scripts` project owns repository checks and test setup. Keep it out of runtime imports.
Update this map when responsibilities or dependencies change. Record boundary
changes and decisions that constrain future work in [docs/decisions/](docs/decisions/README.md)
in the same PR.
