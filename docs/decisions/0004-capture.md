# 0004 Capture authenticated requests in a workspace

Date 2026-12-24
Status Accepted

## Context

A test needs to inspect simulated deliveries and retry lost replies without contacting a provider. Concurrent workers can otherwise take the same keyed delivery twice.

## Decision

The capture engine verifies workspace envelopes with the provider and operation signed together. It runs synchronous provider decisions inside an atomic append per application, tenant and tagged scope. The log retains attempts, injected faults and callback events. Inspection and URL access have separate role checks.

The capture API package supplies Gmail send, Calendar create, update and cancel, and WhatsApp text, template and media providers. Its in-process HTTP fake checks provider-scoped synthetic credentials and sends signed requests through the same engine. It opens no listener. The engine wraps transaction failures in `CaptureStoreError` so the fake can return a generic provider-shaped 500 without exposing storage details. Rejected contexts return 403.

## Alternatives

A second signature scheme would duplicate identity, route and replay checks. Listing and writing workspace strings separately leaves a race between the duplicate check and append.

## Consequences

The memory adapter supports one process. A multi-process host needs a durable adapter that serializes decisions, enforces workspace validity at commit and passes the exported store contract. Retention bounds the retry history. Hosts control outbound access.
