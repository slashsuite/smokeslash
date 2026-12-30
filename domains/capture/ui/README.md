# Private capture viewer

## Host contract

Mount `CaptureViewer` with a stable `post` function. Supply same-origin JSON POST, credentials for that origin only, no caching or redirects and a short timeout. Accept only the four exact string filters (provider, operation, requestId, idempotencyKey) on list. The browser sends a capture UUID and zero-based index on reveal. Never log request bodies, replies, cookies or exceptions.

Handle login and logout in the host. For list and reveal pass parsed JSON to `inspect(host, input)` from `@slashsuite/smokeslash-capture-ui/inspection`. Return its status and only its data as JSON, with no-store even on errors.

- Supply the capture service as `api`. Bind `resolve` to the authenticated request. Return undefined when signed out. Otherwise enter the workspace service anew from server-owned session data. Return that context, a trusted workspace label, session expiry in epoch milliseconds, a random public revision UUID (`version`) and a `check` function that rechecks this exact context and session, including membership and permissions.
- Rotate the revision whenever identity, permissions or scope change. Signal changes on the same-origin `capture-session` broadcast channel. The viewer clears on notification, page hide or focus change and rechecks while visible. A stale revision or expired view requires a fresh check.
- Treat the two permissions independently. A revealer also needs listing permission. A literal marker can appear without a corresponding link. Only the service resolves it. The display shows the lowest 100 distinct marker indices per record and refuses originals longer than 4096 characters. Filters accept up to 256 characters. No message text, recipient names, attachment names or provider replies are returned.

The sample host uses a fixed synthetic account with both roles per session. Tests use independent accounts for the other combinations. Keep the sample on a trusted loopback machine. It provides no real authentication.

## Local walkthrough

From the repository root use Bun and Node 24.

```sh
bun install --frozen-lockfile
bunx moon run web:build
cd apps/web
bun run preview --host 127.0.0.1 --strictPort
```

Open `/captures` on the loopback origin Vite prints. For development use `bun run dev --host 127.0.0.1 --strictPort` in the same directory. Only Vite dev and preview mount the synthetic endpoint. The deployed Worker has no login or capture service.

1. Choose **Start local example**. Pier rehearsal shows two simulated deliveries. Each login creates a new in-memory store and signs both requests with a fresh temporary key.
2. Enter one exact value at a time and choose **Find captures**. Use **Clear filters** between searches. Each value in a row finds the same record. A prefix such as `dock` in Request ID finds none.

   | Provider | Operation | Request ID | Idempotency key |
   | --- | --- | --- | --- |
   | gmail | send | dock-7 | notice-7 |
   | calendar | create | visit-8 | event-8 |

3. Press Enter on the mail row. Check the capture ID, time, accepted outcome, first attempt, two recipients and one attachment. Choose **Reveal [link:0]**, then **Reveal [link:1]**. The second text replaces the first. Neither opens a destination. Escape returns to the row.
4. Open the page again in a second tab and sign out. Both tabs discard the records. Captures expire after 15 minutes and sessions after 30 minutes. Stop Vite with Ctrl+C to discard all sessions.

Run `bunx moon run capture-ui:test` for authorization and projection checks and `bunx moon run web:test-e2e` for the desktop and phone journeys.
