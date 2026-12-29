# 0009. Bind workspace changes to one server session

Accepted

## Context

A person can have several sessions. A workspace membership can remain valid
after a switch. A membership check alone therefore cannot stop an old form
or a write that started before the switch.

## Decision

The host authenticates each request and resolves its application, tenant,
actor, session ID and scope on the server. Use a unique opaque session ID
as the expected version. Never reuse one, even after a switch back. Keep
the credential private. Ignore browser scope headers. Bind forms to the
version that rendered them and reject a mismatch with the current credential.
The host owns transport security, CSRF protection, authentication, role
checks and the session table. Use a separate request ID for each request.

Call `service.enter` with that server record. Use `current(context)` for the
portal. It returns only the current scope and available choices. Without
`switching`, choices are empty and `switchTo` rejects. A fixed host pins
its scope in identity authorization. With switching, supply a positive
`lifetimeMs` and a server policy `permitted(context)` that returns authorised
Live and UAT scopes. The UAT workspace ID names the choice. The engine checks
membership and excludes smoke from both sides of a switch.

Pass only the selected scope to `switchTo(context, scope)`. It checks the
policy again and returns the committed server record with a new ID and
absolute expiry in epoch milliseconds. Install the new credential only
after commit. Discard old forms and outstanding responses. For a lost
response, reauthenticate and read the authoritative record for that session
through an independent host binding. If unresolved, require login. Never
infer Live, replay a switch blindly or use a stale token to fetch its successor.

## Atomicity

Every API and worker must configure the same authority and session fence.
A switchable service rejects a store without `sessions.current` and
`sessions.replace`. The store must also fence every protected read and write.
The engine cannot verify the transaction behavior of a host callback.
`current(request)` must return the membership generation under the same
serialization boundary as the session check, including zero for Live.
Bound contexts cannot be used with unfenced stores. Never use the internal
session ID as a standalone browser bearer token. The trace hook omits it.
Signed envelopes and trusted capture callbacks still carry private context.

- Verify the exact version, actor, application, tenant, scope, active identity,
  current permissions and expiry against trusted state. Use the authoritative
  clock after lock waits. Reject missing or ambiguous rows. Serialize policy
  changes with this check.
- For replacement, also authorize the destination under that lock. Atomically
  replace only the expected row and persist the new expiry within the host's
  absolute login limit. Require exactly one change. The adapter locks both
  workspace memberships and checks generations and deadlines.
- For PostgreSQL supply `sessionFence(tx, expected, next?)`. Use only `tx`.
  Lock the host row through commit, for example with SELECT FOR UPDATE,
  and return true only on success. Without next, verify without rotating.
  A record callback runs speculatively. The final fence rolls it back if a
  replacement committed first. If the write locks first, it commits before
  the switch. Never perform external effects inside the record callback.
  See [the synthetic host](../../domains/workspaces/postgres/test/sessions.ts).
  The memory equivalent is a synchronous compare and swap for tests.

## Other paths and visibility

Recheck at each boundary. Verify signed work with `receive` on every attempt.
Partition cache, file, event and capture keys by application, tenant, kind,
workspace and run. Include actor and permissions for private results.
Publish business metrics only from checked Live work. Use `delivery` to
require capture outside Live. A Live decision still needs host approval.
For asynchronous effects, use a fenced transactional outbox and reauthorize
at the destination with idempotency and equivalent serialization. An earlier
check cannot cancel an irreversible send. Synthetic callbacks prove only
the tested stores and local paths. Each host needs separate evidence for
its authentication, policy races, queues, external sinks and pool settings.

Optionally supply `features.keys` and an OpenFeature-compatible
`features.client.getBooleanValue(key, false, context)`. Call `enabled` with
a checked context. The client receives the actor as targetingKey and scope
attributes. Only an explicit true for a listed key enables visibility.
Failures default to false. A release changes host policy alone. Flags never
authorize access, route data, grant delivery or copy records.

Roll back by stopping new switches, draining or invalidating outstanding
sessions and jobs, then returning to fixed hosts. Keep the fence active
until all bound work has expired.
