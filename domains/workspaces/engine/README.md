# SmokeSlash workspaces

Run `bun run test:workspaces` at the repository root with Bun and Node 24 installed. It builds the engine and runs its contract and the [notes example](../../../apps/workspace-example/src/index.ts) on both runtimes.

## Request boundary

Construct one `service` per application and service name with trusted server adapters. Call `enter` with the authenticated actor, sessionId, requestId, application, optional tenant and explicit scope. Supply the tenant whenever the application uses one. The host must derive these values server-side. Never turn a header, browser preference or flag into permission. Pass the returned context explicitly through pooled handlers. Copies and JSON round trips lose authority.

`IdentityAuthority.authorize` validates the actor/session binding, application, tenant and permission to enter the exact scope, including live. Return null on denial or the current app roles on success. The host enforces its ordinary operation permissions against those roles. Membership grants no extra role. `check` repeats authorization and compares roles and generation. Use it at custom boundaries. Use the service's checked list and write methods for data access. Keep raw adapters and lifecycle methods privileged.

## Lifecycle

Live has only `{kind:"live"}`. Create UAT with `{kind:"uat",workspaceId}` and no deadline. For `{kind:"smoke",workspaceId,runId}` supply an absolute expiry in epoch milliseconds. All clocks use these units. Synchronize clocks. Issue times tolerate one second of skew and expiry has no grace period. Grant or revoke actors with `membership`. Each new grant receives a generation from the workspace counter. Removal invalidates only that member’s existing contexts, even on rejoining. Expiry is enforced on access and can also be processed by a scheduled call to `expire`. Close advances the generation. After closure or expiry call `cleanup(target, limit)` repeatedly until done, 1 to 1000 records per call. Retain tombstones to prevent stale identifiers from reopening.

The memory store is process-local test infrastructure. In production supply a durable WorkspaceStore. Partition every query, cache and object key by application, tenant and full tagged scope. Atomically check membership, the validUntil argument, context and workspace deadlines, open state and generation with writes. Delete only that partition in bounded transactions. Schedule expiry and cleanup yourself. Database policies, migrations and external object deletion are host integrations.

## Service calls and jobs

Use `send` with a messageId unique within the application, tenant, full scope and service pair, keyId, audience, operation and exact UTF-8 payload string. Store the signed body and signature with the payload. HMAC authenticates content without hiding it. Use private transport and storage. Resolve a Web Crypto HMAC-SHA-256 key by keyId and the exact issuer and receiver pair, rejecting unknown combinations. Use distinct random keys for each pair and allow old and new ids during rotation.

On each attempt call `receive(envelope, {issuer,operation,payload}, work, local)` with expected sender and operation from trusted routing, the actual payload and any existing verified local context. Process only those bytes inside work. The envelope lasts at most five minutes. A worker obtains fresh authorization for every attempt. Losing a signed role blocks work. Added roles stay unavailable to the original job. Reject expired jobs and reschedule through an authorized producer if necessary. Never restore a session from queued claims.

ReplayStore must atomically claim an id, bind retries to the identical signature and fence completion with the returned token. Keep finished ids through the replay window. Each callback has a 30 second lease. Complete all effects within that lease and before envelope expiry. After the deadline a successful callback may still mark the id finished only if its claim token remains current. A failed callback leaves the claim unfinished. Retry the original envelope after the lease ends. Await all work inside the callback. Use idempotent sinks or a transactional outbox keyed by message id for crashes after a partial effect. The library cannot roll back remote calls.

## Integrations

Call `observe` to display scope, attach request attributes to traces and exclude non-live activity from business metrics. Redact sensitive identifiers before export. Route all mail, payments and webhooks through `delivery`. Only live returns real delivery. For tests the host must verify an isolated capture target and use only the returned target. The library supplies no network interception, UI, identity provider, database or queue.
