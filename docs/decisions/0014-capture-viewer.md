# 0014 Private capture viewer

Date 2026-12-30
Status Accepted

## Context

An inspector needs to trace a simulated delivery. A capture can include arbitrary provider replies, addresses, credentials and links. Even a redacted message can contain a bare web address or a literal link marker.

## Decision

The private React package accepts a host transport. Its server entry point uses only the capture service's list and reveal operations. The host owns sign-in and resolves a fresh verified non-live context per request. The session revision changes with the principal, permissions or workspace. It detects stale requests and grants no access.

List returns an explicit projection. Only bounded identifiers, time, attempt, outcome, counts and numeric link markers cross the boundary. The four exact filters stay in the request body. A marker can be forged. Before each explicit reveal, list again with the current context, find the record and marker, then ask the service to authorize that one lookup. Check session validity again before returning data.

## Alternatives

Reading the store directly would bypass the service's workspace and role checks. Sending a redacted message to the browser would still disclose free-form text and bare web addresses. The host sends counts and the lowest 100 distinct marker indices instead. The engine numbers links from zero, so high literal indices cannot hide the first links.

## Consequences

The viewer cannot preview message text or provider replies. Revealed text exists only while the detail is open and access remains current. Anyone with permission to reveal can read and copy that one value. If inspectors need more than 100 links per capture, revisit the limit with a paginated service API.

The web sample uses isolated synthetic sessions in loopback Vite middleware. No fixture or session endpoint is deployed with the Worker. A real host must implement its own identity and session checks. No database adapter, public package or engine permissions change.

See the [host contract](../../domains/capture/ui/README.md) and [capture design](0004-capture.md).
