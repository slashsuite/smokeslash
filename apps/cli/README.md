# SmokeSlash for Bun

Install with `bun add @slashsuite/smokeslash`. Use Bun 1.5.0 (tested) and ESM imports.
The CLI, verification, workspaces and capture modules need no optional peers.

```sh
bunx smokeslash --version
bunx smokeslash greet local
bunx smokeslash verify --example
bunx smokeslash verify --example --broken queue-propagation # expected exit 1
```

These synthetic checks exercise the report machinery. They cannot establish that a host isolates data or that a provider delivered anything. Supply host evidence to the adapters in `@slashsuite/smokeslash/verify` for release verification.

## Offline capture

```ts
import { MemoryStore } from "@slashsuite/smokeslash/workspaces";
import { MemoryCaptureStore, encodeRequest } from "@slashsuite/smokeslash/capture";
import { calendarProvider } from "@slashsuite/smokeslash/capture/api";

const spaces = new MemoryStore(Date.now);
const captures = new MemoryCaptureStore(spaces, Date.now);
const payload = encodeRequest({body: {
  summary: "Offline", start: {date:"2027-01-01"}, end: {date:"2027-01-02"}
}});
```

Use the same workspace store for the sender and capture services. Sign the payload with the sender service and pass its envelope to a capture service configured with the Calendar provider. Pass the original issued context to inspect receipts. Copies fail authorization. The Gmail, Calendar and WhatsApp fakes model selected operations with synthetic data only. Memory stores lose state on restart.

## PostgreSQL 18

Install `bun add drizzle-orm@0.45.4` (peer range ^0.45.4). Apply the following SQL once through your migration system before using the PostgreSQL adapter.

```ts
const asset = import.meta.resolve("@slashsuite/smokeslash/workspaces/postgres/lifecycle.sql");
const sql = await Bun.file(new URL(asset)).text();
```

For application queries use only the Bun SQL Drizzle application pool. The host supplies an authenticated server request, identity authority, session fence and Drizzle table.

```ts
import { contextIssuer } from "@slashsuite/smokeslash/workspaces";
import { postgresRuntime } from "@slashsuite/smokeslash/workspaces/postgres";

const store = postgresRuntime({ db, sessionFence });
const issuer = contextIssuer({ application: "books", identity, store });
const context = await issuer.enter(request);
if (!context.roles.includes("editor")) throw new Error("forbidden");
const rows = await store.withScope(context, async (tx) => {
  await tx.insert(notes).values({ body: "draft" });
  return tx.select().from(notes);
});
```

Resolve scope on the server. Verify identity and roles on each request. Keep the original issued object and its database together. The host fence must lock and validate the exact active session and permissions through commit. Only true succeeds. Fixed hosts that pin scope in identity authorization may omit the fence. Use trusted server callbacks, await all queries on `tx` and defer external effects until commit. Never change settings or end the transaction yourself.

Use a trusted search path. The migration owner must force RLS on protected tables. Grant a non-owner role CONNECT, schema USAGE, SELECT on smokeslash_workspace and smokeslash_member, UPDATE(lock_token) on smokeslash_workspace for row locks and only necessary host data access. Prevent role escalation and RLS bypass. Runtime expiry rolls back. Keep `postgresStore`, its record callbacks and separate admin pool in the lifecycle process for expiry and cleanup. See the [adapter guide](https://github.com/slashsuite/smokeslash/blob/main/domains/workspaces/postgres/README.md). Drizzle's declarations reference optional drivers such as Gel. Hosts without those drivers may need skipLibCheck for this adapter.

## Read-only React status

Install `bun add react@19.3.1 react-dom@19.3.1 @slashsuite/ui-react@0.19.0`.
React and React DOM accept ^19.3.1 and UISlash accepts ^0.19.0 (also tested with 0.19.4).

```tsx
import { PublicEnvironmentMode } from "@slashsuite/smokeslash/workspaces/ui";
const status = <PublicEnvironmentMode state={{mode:"test",kind:"uat",serverNow:Date.now()}} />;
```

Use server-verified state. The public indicator and detailed EnvironmentMode display status only. They cannot select a workspace, enable a session or enforce access.
