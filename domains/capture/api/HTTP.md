# Capture API Offline HTTP Fake

In-process `Request -> Response` HTTP adapter for `@slashsuite/smokeslash-capture-api`.
It opens no network sockets, starts no HTTP listeners, holds no real credentials, and performs zero outbound network I/O.

## Supported routes

Default adapters (`gmailHttpAdapter`, `calendarHttpAdapter`, `whatsappHttpAdapter`) map provider-shaped HTTP routes directly to signed capture intake:

| Provider | HTTP Method and Path | Capture Operation | Resource |
| --- | --- | --- | --- |
| `gmail` | `POST /gmail/v1/users/{userId}/messages/send` | `gmail.send` | Decoded `{userId}` |
| `calendar` | `POST /calendar/v3/calendars/{calendarId}/events` | `calendar.create` | Decoded `{calendarId}` |
| `calendar` | `PUT /calendar/v3/calendars/{calendarId}/events/{eventId}` | `calendar.update` | `{calendarId}/{eventId}` |
| `calendar` | `DELETE /calendar/v3/calendars/{calendarId}/events/{eventId}` | `calendar.cancel` | `{calendarId}/{eventId}` |
| `whatsapp` | `POST /vXX.X/{phone-number-id}/messages` | `whatsapp.text`, `whatsapp.template`, or `whatsapp.media` | Decoded `{phone-number-id}` |

Notes:
- Calendar routes accept optional `?sendUpdates=all|externalOnly|none` query parameters and reject conflicting query and body values.
- WhatsApp routes map the parsed JSON `body.type` strictly to a supported capture operation: omitted or `"text"` -> `whatsapp.text`, `"template"` -> `whatsapp.template`, and `"image" | "document" | "audio" | "video" | "sticker"` -> `whatsapp.media`. Unsupported `type` values return HTTP `400` in a Meta `OAuthException` error envelope (`code: 131009`).
- `Idempotency-Key` is forwarded into `encodeRequest` for idempotent retry and `409` conflict handling.
- Injected `timeout` faults return HTTP `504` (`DEADLINE_EXCEEDED` for Google adapters, Meta `OAuthException` `code: 131000` for WhatsApp); injected `refuse` faults return the provider's `503` response.
- Successful `DELETE` responses return HTTP `204 No Content` with an empty body.
- Unsupported methods return HTTP `405` with an `Allow` header; unknown routes (including `/upload/gmail/v1/...` and `/vXX.X/{phone-number-id}/media`) return HTTP `404`.

## Synthetic-only credentials

Every configured credential must use an explicit synthetic Bearer token matching `smokeslash_synthetic_[A-Za-z0-9._-]{4,128}` and declare the provider names it may access.
Configuration rejects empty credential lists and real-looking tokens (`ya29.`, `1//`, `AIza`, `EAA`, `eyJ`, or any token missing the `smokeslash_synthetic_` prefix).

- Missing or unrecognized Bearer tokens return HTTP `401` (`UNAUTHENTICATED`) with `WWW-Authenticate: Bearer realm="smokeslash-synthetic"`.
- Valid synthetic tokens used against an unauthorized provider return HTTP `403` (`PERMISSION_DENIED`).
- Presented tokens are verified in constant time and are never echoed in responses, error bodies, or captured entries.

## Trusted context boundary

`createCaptureHttpFake` signs every accepted request through an injected `TrustedCaptureContext` (created with `createTrustedCaptureContext` from a verified workspace `Context` and sender service).
HTTP callers cannot choose or override tenant, workspace, run, actor, or scope via headers, query parameters, or body fields.
Live or expired contexts are rejected by signed capture intake and return HTTP `403`.
Capture store transaction failures return HTTP `500` in the routed provider error format.

## Extensibility

`createCaptureHttpFake` accepts an `adapters` array of `HttpProviderAdapter` objects.
Additional provider adapters can register their own route matcher, request parser (including per-request operation resolution), and provider-shaped `formatError` formatter alongside `gmailHttpAdapter`, `calendarHttpAdapter`, and `whatsappHttpAdapter` without modifying core HTTP routing or existing providers.
