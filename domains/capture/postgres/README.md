# PostgreSQL capture store

This private workspace package shares a UAT or smoke log across Bun workers. It uses PostgreSQL 18 and Drizzle 0.45.4. It starts no service and makes no provider calls.

## Install once

1. Apply the [workspace migration and runtime grants](../../workspaces/postgres/README.md) first. Use a trusted search path and the same database for all pools.
2. Provision separate logins outside the migration. Neither may own objects, create roles or schemas, assume other roles or hold superuser privileges. Give each CONNECT and schema USAGE. The application login needs NOBYPASSRLS. The cleanup login needs BYPASSRLS and NOINHERIT with no role memberships. Give it no other table privileges. Audit grants through PUBLIC, default privileges, views and functions. BYPASSRLS applies across the cluster.
3. Run the following in a host migration with a Bun SQL owner connection. Use simple lowercase role names. The installer checks role attributes, creates a fresh table in public and applies the policies and grants in one transaction. Running it again fails.

```ts
import { installCaptureTable } from "@slashsuite/smokeslash-capture-postgres";

await installCaptureTable(owner, "app_runtime", "capture_cleanup");
```

The runtime can select entries and insert only expiry and payload. The workspace transaction supplies the scope. The cleaner can delete rows and select the five scope columns, position and expiry. It has no payload access. Keep the migration connection out of both paths.

## Use

```ts
import { postgresRuntime } from "@slashsuite/smokeslash-workspaces-postgres";
import { postgresCaptureStore } from "@slashsuite/smokeslash-capture-postgres";

const runtime = postgresRuntime({ db, sessionFence });
const store = postgresCaptureStore({ runtime, cleanup });
```

Use separate Drizzle Bun SQL connections for the application (`db`) and privileged maintenance (`cleanup`). Keep both private. Give the capture engine the store and use the same trusted workspace engine instance for issuance. Follow the [session fence rules](../../workspaces/postgres/README.md#application-transactions). Only read and transact call the runtime. Pass the optional third argument to `withScope(context, work, validUntil)` for a shorter attempt deadline. Omitting it retains the context deadline. Use a shared `now` function in epoch milliseconds for controlled tests only.

The raw log contains the original links. Restrict raw access, backups and exports. Expose only the engine's role-checked inspection and reveal operations. Disable parameter and result logging, including Drizzle loggers, tracing and PostgreSQL bind parameter logs. Keep trusted decision callbacks synchronous and free of external effects. Never put private data in their errors. The engine exposes provider responses to inspectors. Custom providers must make those bodies safe for inspection.

Use plain JSON data for responses. The store preserves strings, booleans, null, finite numbers other than negative zero, dense arrays and plain objects with enumerable string data keys. It rejects lossy values, conversion hooks, accessors, cycles and extra array properties. Keep expiry in safe integer milliseconds.

Schedule `purge(limit)` to delete expired entries across scopes. Expiry hides them before deletion. After closing a workspace, run `remove(target, limit)` until `done` is true. This privileged operation removes the oldest entries, including expired ones, without checking lifecycle state. Both limits must be positive safe integers. Keep batches small because cleanup transactions serialize.

## Verify

Follow the [disposable PostgreSQL setup](../../workspaces/postgres/README.md#local-gate) and run `bunx moon run capture-postgres:test workspaces-postgres:test --force`. Each capture suite creates its own database and roles, uses synthetic data and drops them on teardown.
