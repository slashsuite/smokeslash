# PostgreSQL workspace store

Only Bun SQL with `drizzle-orm/bun-sql` on PostgreSQL 18 is tested.

## Local gate

Use a disposable instance on an isolated machine. This example allows passwordless local access. Docker also works in place of Podman.

```sh
podman run --rm -d --name smoke-tests -p 127.0.0.1:55439:5432 \
  -e POSTGRES_HOST_AUTH_METHOD=trust docker.io/library/postgres:18
until podman exec smoke-tests pg_isready -U postgres -h 127.0.0.1; do sleep 1; done
export SMOKESLASH_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55439/postgres
bunx moon run workspaces-postgres:test
# Run the full gate in this shell before stopping the service.
podman stop smoke-tests
```

The suite fails without a superuser URL. It creates and drops a random database and login roles, including a deliberately unsafe BYPASSRLS reader.

## Host integration

Apply [lifecycle.sql](lifecycle.sql) once through the host migration system. The adapter never migrates at startup. Use the grants and forced RLS below before accepting requests.

### Application transactions

Use the application login alone in the server process. With a host Drizzle table named `notes` and a verified server request:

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

Authenticate each request on the server. Resolve the application, tenant, scope, actor, session ID and request ID there. Supply `identity.authorize(request)` to verify the binding and return current roles or null. Issue a fresh context per request. Keep that frozen object private and use the same engine module and database. Copies fail. The shared issuance check accepts contexts from other trusted issuers in the same module. It cannot identify the intended pool or reauthorize roles.

For switchable sessions pass `sessionFence(tx, expected)` to every runtime. During issuance and after speculative work, lock the authoritative host session through commit. Check the exact credential, principal, scope, current permissions and expiry after lock waits. Serialize policy changes with that check. Only literal true succeeds. A bound context requires a fence. Omit it only for a fixed host that enforces its own binding. See [session duties](../../../docs/decisions/0009-sessions.md).

Use only the supplied transaction. Await all queries. Never pass untrusted callbacks or SQL, change settings, control the transaction, retain it or perform external effects. Return data only after `withScope` resolves. Errors, stale sessions and elapsed deadlines roll back writes. The runtime leaves even a due workspace unchanged. Schedule expiry and cleanup in the privileged process.

### Lifecycle and record store

Create separate Drizzle pools for the same database and trusted search path. Pass `postgresStore({ db, admin, records })` to the engine service with a separate replay store. Supply `now` in epoch milliseconds for a controlled clock shared with the service. The default uses PostgreSQL clock_timestamp().

Implement these callbacks using only the supplied transaction. Await all queries and keep callbacks short. Do not change settings, commit, cache query results across scopes or use a second connection.

- `insert(tx, context, value)` inserts the host record, omitting the five defaulted columns.
- `select(tx, context)` returns strings in the order the application needs.
- `remove(tx, target, limit)` deletes at most the requested batch (1 through 1000), returning `{ deleted, done }`. Check for remaining records across all protected tables before returning true. That marks a permanent tombstone.

A pending close or revocation can be overtaken by another reader or writer while a shared lock is held. Continuous traffic can delay the change indefinitely. Stop admitting new work and drain in-flight callbacks when prompt closure matters. Treat the change as effective only once its transaction commits.

See [the fixture](test/postgres.test.ts) for runnable callbacks. The adapter explicitly selects READ COMMITTED. Reads and writes lock a non-live workspace FOR SHARE before reading membership in a second statement. Lifecycle changes take FOR UPDATE. Time checks surround the callback. Missing context cannot see rows. Verified live explicitly sets scope_kind to live.

## Roles and trust

Use a separate migration role as owner. Use NOSUPERUSER NOBYPASSRLS runtime roles with no ownership, schema creation, inherited elevated privileges or ability to assume stronger roles. Grant CONNECT and schema USAGE plus only the required operations. For example, for a notes host with application role app_runtime and admin role workspace_admin:

```sql
GRANT SELECT ON smokeslash_workspace, smokeslash_member TO app_runtime;
GRANT UPDATE(lock_token) ON smokeslash_workspace TO app_runtime;
GRANT SELECT, INSERT, UPDATE ON smokeslash_workspace TO workspace_admin;
GRANT SELECT, INSERT, DELETE ON smokeslash_member TO workspace_admin;
GRANT SELECT, INSERT, UPDATE, DELETE ON notes TO app_runtime;
GRANT SELECT, DELETE ON notes TO workspace_admin;
```

The unused lock_token permits FOR SHARE. Keep admin access inside trusted lifecycle code. Both roles can read lifecycle metadata. Never grant TRUNCATE. RLS protects missed filters. Application SQL can set arbitrary settings, so injection or hostile SQL defeats this protection. Parameterize values. FORCE covers ordinary owner queries, but owners can disable it. Superusers and BYPASSRLS ignore policies. Audit SECURITY DEFINER functions and owner-rights views for elevated access.

## Add a protected table

Inventory tables first. Explicitly exempt only audited shared references such as a read-only ISO currency catalog with no tenant or workspace data. For each other table, pause writers or dual-write during migration. Scope identifiers must be well-formed Unicode without NUL. All five columns must be text with deterministic equality. Reuse compatible application and tenant columns. For UUID tenants, retain the original key and enforce a matching canonical text representation with a host constraint. For a table without them:

```sql
ALTER TABLE notes ADD COLUMN application text, ADD COLUMN tenant text,
  ADD COLUMN scope_kind text, ADD COLUMN workspace_id text, ADD COLUMN run_id text;

-- Populate from verified host provenance, including tenant and test run.
UPDATE notes n SET application=m.application, tenant=m.tenant,
  scope_kind=m.scope_kind, workspace_id=m.workspace_id, run_id=m.run_id
FROM verified_note_scope m WHERE m.note_id=n.id;

SELECT id FROM notes WHERE application IS NULL OR application=''
  OR tenant IS NULL OR scope_kind IS NULL OR workspace_id IS NULL OR run_id IS NULL
  OR NOT ((scope_kind='live' AND workspace_id='' AND run_id='')
    OR (scope_kind='uat' AND workspace_id<>'' AND run_id='')
    OR (scope_kind='smoke' AND workspace_id<>'' AND run_id<>''));
```

Stop if any rows remain or ownership is ambiguous. Never assume legacy rows are live. Empty text means absent tenant, workspace or run. Run the SQL returned by `scopePolicy("public.notes")` in the host migration after backfill, before reopening access. It sets defaults and NOT NULL, checks scope shape and forces RLS. A restrictive policy caps existing permissive policies. Keep additional host authorization rules restrictive because permissive policies combine with OR.

Include all five columns in scoped keys on both sides. For example, after classifying comments as well:

```sql
ALTER TABLE notes ADD UNIQUE
  (application, tenant, scope_kind, workspace_id, run_id, slug);
ALTER TABLE comments ADD FOREIGN KEY
  (application, tenant, scope_kind, workspace_id, run_id, note_slug)
  REFERENCES notes (application, tenant, scope_kind, workspace_id, run_id, slug);
```

Audit old global uniqueness and foreign keys separately. Constraint checks can disclose collisions across scopes. Plan replacement before allowing duplicate business keys.

## Reports

Use `CREATE VIEW note_counts WITH (security_invoker=true) AS SELECT count(*) FROM notes` and grant readers scoped access to underlying tables. Run typed aggregates inside `withScope` on the supplied transaction. Protect materialized results separately. Replication, exports, warehouses and BI caches can outlive or bypass source policies. Carry all five columns through joins, grouping, storage and cache keys, enforce equivalent access at each destination, and publish business metrics only from verified live data. Test each reader with mixed synthetic data.
