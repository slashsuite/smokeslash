# 0008 Deployment smoke verification

Date 2026-12-29
Status Accepted

## Context

A health probe cannot establish that writes stay in a synthetic workspace or
that delivery uses fakes. Duplicate deployment notifications and overlapping
runs can also contaminate evidence.

## Decision

Expose a separate deployment verdict through the existing verification entry
point. Require a deterministic journey, successful Bombadil exploration,
independent run-bound evidence and all six checks in [0006](0006-host-verification.md).
Keep the ordinary CLI example and canonical check list unchanged.

The consumer authenticates events, claims deployments durably, provisions
short-lived sessions and enforces isolation at each effect. It owns evidence
readers, scoped deletion and an independent expiry job. The adapter accepts
only a trusted local executable and synthetic loopback service. The browser
receives no session secret. See the [host contract](../../apps/cli/VERIFY.md).

## Alternatives

A seventh canonical check would impose a browser on every release verifier.
A process-local claim would allow duplicate runs across workers. Shared UAT
sessions would make ownership and cleanup ambiguous.

## Consequences

A local pass applies only to the supplied readers and scenarios. It cannot
authorise hosted activity. Consumers must prove concurrent isolation separately
before any post-go-live use. No workflow, global switch or release automation
is installed.
