# 0010 Staff switch requests go through the host

Date 2026-12-29
Status Accepted

## Context

[Workspace status](0002-workspace-status.md) serves fixed and public pages.
Interactive hosts also need to reset all modules when a session changes.

## Decision

Keep the two indicators read-only. Offer a separate staff menu in the UI
entry point. The host supplies one verified snapshot and owns the switch,
recovery and invalidation of all module data. Apply [session fencing](0009-sessions.md)
to every operation. Treat tab notifications as reasons to read again.

The web example uses the engine only in local Vite middleware. A synthetic
login cookie identifies an independent binding. Each replacement rotates a
separate form version. The browser never sees the private engine record.

## Alternatives

A client-side mode toggle cannot fence writes. An in-memory session service
in the deployed Worker could lose state between requests.

## Consequences

The example can test interrupted requests and revoked access without a
deployed service. It proves no production identity or delivery policy.
Hosts provide those integrations and their own safe destination.
