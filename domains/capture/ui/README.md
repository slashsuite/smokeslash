# Private capture viewer

## Host contract

Mount `CaptureViewer` with a stable `post` function. Supply same-origin JSON POST, credentials for that origin only, no caching or redirects and a short timeout. Accept only the four exact string filters (provider, operation, requestId, idempotencyKey) on list. The browser sends a capture UUID and zero-based index on reveal. Never log request bodies, replies, cookies or exceptions.

Handle login and logout in the host. For list and reveal pass parsed JSON to `inspect(host, input)` from `@slashsuite/smokeslash-capture-ui/inspection`. Return its status and only its data as JSON, with no-store even on errors.

- Supply the capture service as `api`. Bind `resolve` to the authenticated request. Return undefined when signed out. Otherwise enter the workspace service anew from server-owned session data. Return that context, a trusted workspace label, session expiry in epoch milliseconds, a random public revision UUID (`version`) and a `check` function that rechecks this exact context and session, including membership and permissions.
- Rotate the revision whenever identity, permissions or scope change. Signal changes on the same-origin `capture-session` broadcast channel. The viewer clears on notification, page hide or focus change and rechecks while visible. A stale revision or expired view requires a fresh check.
- Treat the two permissions independently. A revealer also needs listing permission. A literal marker can appear without a corresponding link. Only the service resolves it. The display shows at most 100 distinct markers per record and refuses originals longer than 4096 characters. Filters accept up to 256 characters. No message text, recipient names, attachment names or provider replies are returned.

The sample host uses a fixed synthetic account with both roles per session. Tests use independent accounts for the other combinations. Keep the sample on a trusted loopback machine. It provides no real authentication.
