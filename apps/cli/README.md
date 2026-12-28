# SmokeSlash for Bun

Install with `bun add @slashsuite/smokeslash`. Use Bun 1.4.5 (tested) and ESM imports.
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

Install `bun add drizzle-orm@0.45.4` (peer range ^0.45.4). Apply the following SQL once through your migration system before using `postgresStore` from `@slashsuite/smokeslash/workspaces/postgres`.

```ts
const asset = import.meta.resolve("@slashsuite/smokeslash/workspaces/postgres/lifecycle.sql");
const sql = await Bun.file(new URL(asset)).text();
```

Supply separate Bun SQL Drizzle pools for application and administrative access, a trusted search path and transaction-scoped record callbacks. Configure row security, grants and replay storage separately. See the [adapter guide](https://github.com/slashsuite/smokeslash/blob/main/domains/workspaces/postgres/README.md). Drizzle's declarations reference optional drivers such as Gel. Hosts without those drivers may need skipLibCheck for this adapter.

## Read-only React status

Install `bun add react@19.3.1 react-dom@19.3.1 @slashsuite/ui-react@0.19.0`.
React and React DOM accept ^19.3.1 and UISlash accepts ^0.19.0 (also tested with 0.19.4).

```tsx
import { PublicEnvironmentMode } from "@slashsuite/smokeslash/workspaces/ui";
const status = <PublicEnvironmentMode state={{mode:"test",kind:"uat",serverNow:Date.now()}} />;
```

Use server-verified state. The public indicator and detailed EnvironmentMode display status only. They cannot select a workspace, enable a session or enforce access.
