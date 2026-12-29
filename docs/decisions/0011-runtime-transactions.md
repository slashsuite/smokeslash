# 0011 Scoped application transactions

Date 2026-12-29
Status Accepted

## Context

A host needs typed queries across its own tables. The record store in
[decision 0003](0003-postgres.md) requires an administrative pool and
string record callbacks. An application process should hold only its own
database login.

## Decision

Use `contextIssuer({ application, identity, store })` from the workspace engine
with `store = postgresRuntime({ db, sessionFence })` from the PostgreSQL adapter.
The issuer shares the full service's request validation, role authorization,
membership generation and optional session check. It needs no signing keys,
replay store or lifecycle access. Keep the original frozen context in process.

Use `store.withScope(context, fn)` for trusted server code. One READ COMMITTED
transaction sets all five local values. For UAT and smoke it takes a shared
workspace lock before reading the member generation in a separate statement.
It checks deadlines before work and again after the final session check.
Only a successful commit releases the typed result. The host authenticates
each request, checks operation permissions and implements the
[session fence](0009-sessions.md). A callback can run before a stale session
is detected. Use only its transaction and defer external effects.

The migration owner forces RLS on each protected table. Grant the non-owner
application role CONNECT, schema USAGE, SELECT on both lifecycle tables and
UPDATE(lock_token) on smokeslash_workspace for FOR SHARE. This exposes
membership metadata. Grant only necessary host table and session privileges.
Deny role escalation, schema creation, superuser and BYPASSRLS. The application
cannot change lifecycle state. Only the lifecycle process holds the admin
pool for membership changes, closure, expiry and cleanup.

## Alternatives

Passing a dummy admin pool still routes expiry to a privileged operation.
Per-host scope code would duplicate the checks and lock order. An arbitrary
SQL endpoint could change local settings and defeat the policies.

## Consequences

Runtime expiry rolls back without recording a state change. The lifecycle
process must schedule expiry and cleanup. Its full store retains lazy expiry.
A context proves issuance within this engine instance. It does not bind a
particular issuer or database. Keep trusted issuers and pools paired and
authorize every operation. Roll back by removing callers and reverting this
PR. The schema and existing store API stay unchanged.
