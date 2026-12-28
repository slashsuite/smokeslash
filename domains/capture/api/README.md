# Capture API providers

Offline provider implementations built on `@slashsuite/smokeslash-capture`.

## Gmail (`gmailProvider`)

Registers as provider `gmail` with operation `send` (signed envelope operation `gmail.send`), matching the public Gmail REST API v1 `users.messages.send` contract for offline capture:

- **Request**:
  - `resource` (optional): Gmail `userId`. Defaults to `"me"`. Accepts `"me"` or a valid email address.
  - `body`: JSON object containing:
    - `raw` (required): RFC 4648 base64url-encoded RFC 5322 email message (default max decoded size 5 MiB for simple JSON upload).
    - `threadId` (optional): 16-character lowercase hexadecimal Gmail thread ID matching an earlier accepted capture in the same partition.
    - `labelIds` (optional): array of strings. Validated for shape and ignored on send.
- **Validation**:
  - Rejects non-object bodies, missing/invalid base64url `raw`, oversized messages, malformed headers, missing recipients (`To`, `Cc`, `Bcc`), invalid email addresses in `To`/`Cc`/`Bcc`/`From`, invalid `userId`, invalid `labelIds`, and invalid `threadId` format with HTTP `400` and a Google API `INVALID_ARGUMENT` error body.
  - Rejects an unknown `threadId` (not present in the partition's accepted history) with HTTP `404` and a Google API `NOT_FOUND` error body.
  - Injected `refuse` faults return HTTP `503` with a Google API `UNAVAILABLE` error body.
- **Response**:
  - HTTP `200` with `{ id, threadId, labelIds: ["SENT"] }`.
  - `id` is a 16-character lowercase hexadecimal string. When `threadId` is omitted, `threadId` equals `id`.
  - Never echoes raw request payloads, credentials, or private links into responses.
- **Captured metadata (`Message`)**:
  - `recipients`: deduplicated, lowercase addresses from `To`, `Cc`, and `Bcc`.
  - `content`: normalized `Subject` and decoded text body (links are redacted by `capture-engine`).
  - `attachments`: decoded attachment metadata (`name`, `mediaType`, `size`, `sha256`).
  - `resource`: the resolved Gmail `threadId`.

## Calendar (`calendarProvider`)

Registers as provider `calendar` with operations `create`, `update`, and `cancel` (signed envelope operations `calendar.create`, `calendar.update`, `calendar.cancel`), matching the public Google Calendar API v3 `events.insert`, `events.update`, and `events.delete` contracts for offline capture:

- **Request**:
  - `create`:
    - `resource` (optional): `calendarId`, defaulting to `"primary"`. Accepts `"primary"` or a valid email-shaped calendar ID.
    - `body`: JSON object with required `start` and `end` (`{ date, timeZone? }` for all-day events or `{ dateTime, timeZone? }` with RFC 3339 offset for timed events), and optional `id` (5 to 1024 base32hex `[a-v0-9]` characters), `summary`, `description`, `location`, `status` (`"confirmed" | "tentative"`), `attendees` (`email`, optional `displayName`, `optional`, `responseStatus`, `comment`), and `sendUpdates` (`"all" | "externalOnly" | "none"`).
  - `update`:
    - `resource` (required): `"<eventId>"` (on `"primary"`) or `"<calendarId>/<eventId>"`.
    - `body`: full replacement event object (same schema as `create`; if `body.id` is provided it must match `eventId`).
  - `cancel`:
    - `resource` (required): `"<eventId>"` (on `"primary"`) or `"<calendarId>/<eventId>"`.
    - `body`: `null` or `{ sendUpdates? }`.
- **Validation and partition-local state**:
  - Rejects malformed bodies, invalid `calendarId`/`eventId`, invalid or non-existent RFC 3339 dates/datetimes, mixed `date` and `dateTime`, empty or reversed time ranges, invalid IANA `timeZone` values, invalid attendee emails or statuses, and unknown `sendUpdates` with HTTP `400` and a Google API `INVALID_ARGUMENT` error body.
  - Rejects `update` and `cancel` for an unknown event or an event from another run/calendar with HTTP `404` (`NOT_FOUND`).
  - Rejects `create` with a duplicate `id` on the same calendar (including previously cancelled IDs) with HTTP `409` (`ALREADY_EXISTS`).
  - Rejects `update` and `cancel` on an already-cancelled event with HTTP `410` (`FAILED_PRECONDITION`, reason `"deleted"`).
  - Injected `refuse` faults return HTTP `503` (`UNAVAILABLE`).
- **Response**:
  - `create` and `update`: HTTP `200` with a safe synthetic Google Calendar v3 `calendar#event` resource (`kind`, `etag`, `id`, `status`, `created`, `updated`, `creator`, `organizer`, `start`, `end`, `iCalUID`, `sequence`, `eventType`, and normalized `attendees` containing only `email`, `optional`, and `responseStatus`). User-controlled free-text fields (`summary`, `description`, `location`, attendee `displayName` and `comment`) and unknown request properties are never echoed into provider responses or replayed responses. Inspector lists include the redacted content described below.
  - `cancel`: HTTP `204` with `body: null`.
- **Captured metadata (`Message`)**:
  - `recipients`: deduplicated lowercase attendee emails (on `cancel`, the cancelled event's attendees).
  - `content`: normalized summary/time/location/description (links are redacted by `capture-engine`, while original links remain available to authorized `reveal` callers) or cancellation summary derived from the redacted partition history.
  - `attachments`: `[]`.
  - `resource`: `<calendarId>/<eventId>`.

## Limitations

The HTTP fake and the Gmail, Calendar and WhatsApp providers simulate a subset of each service:

- **No network or credentials**: never contacts Gmail, Calendar, or OAuth endpoints and holds no real credentials.
- See [WhatsApp](whatsapp.md) for offline text, template and media capture. See [HTTP routing](HTTP.md) for Gmail, Calendar, and WhatsApp with synthetic credentials.
- **Gmail simple JSON `raw` upload only**: enforces the 5 MiB simple JSON upload cap; does not support `uploadType=media`, resumable uploads, or `drafts.send`.
- **Gmail partition-local threading**: `threadId` resolution checks only accepted captures in the current workspace/run partition; it does not pre-seed external mailbox threads or auto-thread by `Subject` / `In-Reply-To` / `References`.
- **Gmail labels and callbacks**: request `labelIds` are ignored on send (always `["SENT"]`); custom labels, inbox rules, and bounce/delivery callbacks are not implemented.
- **Gmail MIME subset**: decodes UTF-8 `text/plain`, `text/html`, and `multipart/*` (`7bit`, `8bit`, `binary`, `quoted-printable`, `base64`). To avoid exposing encoded links, capture omits text parts with unsupported charsets or NUL bytes, and HTML containing script tags, backslashes, encoded colons, slashes or character references immediately before `://`. Attachment names containing `=?` become `attachment`. Subjects containing `=?` are omitted because RFC 2047 encoded-words can hide links. Redaction covers literal URLs in supported text, and cannot detect arbitrary encodings or secrets in free text. Use synthetic data only. Does not decode non-UTF-8 charsets, S/MIME, or nested `message/rfc822` parts.
- **Calendar supported subset**: `update` uses full-replacement (`PUT`) semantics rather than `PATCH`; recurrence rules (`RRULE`/instances), reminders, conference data (`hangoutLink`/`htmlLink`), file attachments, ACLs, free/busy queries, `If-Match` etag preconditions, and restoring cancelled events are not implemented.
- **Calendar timestamps and partition-local history**: timed `dateTime` values require an explicit RFC 3339 timezone offset (`Z` or `+/-HH:MM`); Calendar IDs are literal, so `primary` and the organizer email are distinct. Event lookup, uniqueness, and cancellation state are scoped strictly to accepted/timed-out captures in the current workspace/run partition.
