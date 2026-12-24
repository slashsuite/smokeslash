# Capture engine

Use `@slashsuite/smokeslash-capture` to exercise a fake in a single process. The [synthetic provider](test/provider.ts) and [tests](test/capture.test.ts) show the complete setup. No provider ships with the package.

1. Share the workspace store and clock with `new MemoryCaptureStore(spaces, now)`. Configure a receiving workspace service named `capture` whose identity adapter can validate the sender's session. Register trusted providers, issuers and inspection roles with `captureService`.
2. Encode a JSON request once with `encodeRequest`. Sign that exact payload with `sender.send(c, { audience: "capture", operation: "sample.send", payload, keyId, messageId })`. Pass the envelope, issuer, payload, provider `sample` and bare operation `send` to `accept`.
3. Sign each retry with a fresh message ID. Within a provider and operation, a retained successful key replays the original response, including after a timeout. Changed bytes conflict. Refusals leave the key free. Unkeyed calls always deliver. Attempts count by key or, without one, request ID.
4. Enter a fresh context on the receiver. Inspectors can filter `list`, queue a one-shot `inject` fault for the next matching attempt (including a keyed retry) and pass the result of `callback` to their own handler. A timeout consumes the next matching attempt. Only a taken message can lose its success reply. A provider refusal or key conflict still returns its error and leaves no timeout queued. Revealers alone can call `reveal(c, captureId, 0)` for the first URL. Message strings replace scheme:// URLs with zero-based placeholders. Bare www. links remain visible.

Providers must be synchronous and pure apart from ID generation. Return safe synthetic responses and normalized message fields only. Never echo raw requests, credentials or private links into responses, keys or event names. Provider history contains redacted captures from this provider in this partition. Treat the store as privileged because it holds link originals. Entries disappear after 24 hours by default. Schedule bounded `purge(limit)` calls and call `remove(target, limit)` after closure until done. Restarting loses the log. Adapter authors can import `storeContract` from the package's `./store-contract` export.

## Delivery boundary

This is not network interception. Use `workspaces.delivery(c, hooks, target)` before routing. Only a verified live result permits real delivery. A missing or unavailable fake must throw. Never fall back to a real transport on capture errors. Non-live hosts should have no real provider credentials and deny outbound traffic to gmail.googleapis.com, www.googleapis.com, graph.facebook.com and OAuth token hosts including oauth2.googleapis.com.
