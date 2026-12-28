# WhatsApp Cloud API capture provider (`whatsappProvider`)

Offline provider implementation built on `@slashsuite/smokeslash-capture`, matching the public Meta WhatsApp Business Cloud API `POST /{phone-number-id}/messages` contract for the supported text, template, and media subset.

## Registration

- **Provider name**: `whatsapp`
- **Operations**: `text`, `template`, `media` (signed envelope operations `whatsapp.text`, `whatsapp.template`, `whatsapp.media`)
- **Modules**:
  - `src/whatsapp.ts`: `createWhatsAppProvider`, `whatsappProvider`, envelope validation, text/template/media handlers, and status webhook callback builder.
  - `src/whatsapp-template.ts`: template name, language, component, and parameter validation.
  - `src/whatsapp-media.ts`: media object validation and offline attachment metadata extraction.
  - `src/whatsapp-types.ts`: response/error/webhook types, ID generators, and Meta Graph error builders.

## Supported Request Subset

### Common Envelope

- `resource` (optional): Meta `phone_number_id`, 1-32 ASCII digits (`/^[0-9]{1,32}$/`).
- `body` (required): JSON object containing:
  - `messaging_product` (required): must be `"whatsapp"`.
  - `recipient_type` (optional): when present, must be `"individual"`.
  - `to` (required): E.164 recipient phone number with optional leading `+` (`/^\+?[1-9][0-9]{6,14}$/`). Normalized to digits-only `wa_id`.
  - `context` (optional): `{ message_id }` reply reference matching `wamid.*`.
  - `biz_opaque_callback_data` (optional): string up to 512 characters.

### Text (`operation: "text"`)

- `type` (optional): `"text"` (default when omitted).
- `text` (required): `{ body, preview_url? }`:
  - `body`: non-empty string up to 4096 characters.
  - `preview_url`: optional boolean.

### Template (`operation: "template"`)

- `type` (required): `"template"`.
- `template` (required):
  - `name`: 1-512 lowercase alphanumeric or underscore characters (`/^[a-z0-9_]{1,512}$/`).
  - `language`: `{ code, policy? }` where `code` matches `/^[a-z]{2,3}(?:[_-][A-Za-z0-9]{2,8})*$/` and optional `policy` is `"deterministic"`.
  - `components` (optional, up to 10): array of `{ type, parameters, sub_type?, index? }`:
    - `header`: supports `text`, `currency`, `date_time`, `image`, `document`, and `video` parameters.
    - `body`: supports `text`, `currency`, and `date_time` parameters.
    - `button`: requires `sub_type` (`"quick_reply" | "url" | "copy_code"`) and `index` (`0`-`9` as string or integer), with matching `payload`, `text`, or `coupon_code` parameter.

### Media (`operation: "media"`)

- `type` (required): `"image" | "document" | "audio" | "video" | "sticker"`.
- `body[type]` (required): media object with:
  - Exactly one of `id` (`/^[A-Za-z0-9_-]{1,128}$/`) or `link` (`http:` or `https:` URL up to 2048 characters).
  - `caption` (optional, up to 1024 characters): allowed on `image`, `document`, and `video`; rejected on `audio` and `sticker`.
  - `filename` (optional, up to 255 characters, no path separators or null bytes): allowed on `document` only; rejected on all other media types.

## Response and Error Shapes

- **Success (`200`)**:
  - `{ messaging_product: "whatsapp", contacts: [{ input, wa_id }], messages: [{ id, message_status? }] }`.
  - `id` is a synthetic `wamid.<base64url>` identifier.
  - Template responses include `message_status: "accepted"`.
  - Never echoes message bodies, captions, template variables, media URLs, or credentials.
- **Validation rejection (`400`)**:
  - Meta Graph API `OAuthException` error envelope with code `100` (missing/structural invalid parameter) or `131009` (invalid parameter value), `error_data: { messaging_product: "whatsapp", details }`, and `fbtrace_id`.
- **Injected `refuse` fault (`503`)**:
  - Meta Graph API `OAuthException` with code `131000` (`"Something went wrong"`).
- **Status webhook callback (`provider.callback`)**:
  - Supports `"sent"`, `"delivered"`, `"read"`, and `"failed"` events on accepted captures, returning a `whatsapp_business_account` webhook status payload.

## Captured Metadata (`Message`)

- `recipients`: `[wa_id]` (digits-only normalized phone number).
- `content`:
  - `text`: `text.body` (links redacted by `capture-engine`).
  - `template`: `template:<name> (<language>)`.
  - `media`: caption and/or media reference (`link` URLs are redacted by `capture-engine` and revealable via `api.reveal`).
- `template` (template operation only): `{ name, language, variables }` with ordered parameter values (links in variables are redacted by `capture-engine`).
- `attachments`: offline attachment descriptors (`name`, `mediaType`, `size: 0`, deterministic `sha256` of the canonical media descriptor) for media messages and template media headers.
- `resource`: the minted `wamid`.

## Limitations

- **No network or media fetching**: never contacts Meta Graph API endpoints, never fetches media `link` URLs, and holds no credentials; attachment `size` is always `0` and `sha256` hashes the canonical media reference rather than remote bytes.
- **HTTP routing**: `createCaptureHttpFake` accepts WhatsApp sends (`POST /vXX.X/{phone-number-id}/messages`); see [HTTP.md](HTTP.md).
- **Unsupported Cloud API message types**: interactive, location, contacts, reaction, and flow messages, media upload (`/{phone-number-id}/media`), and template catalog/registry lookups are out of scope for this slice.
- **Offline validation only**: does not verify phone numbers against live WhatsApp accounts, does not check template approval status, and does not enforce Meta's 24-hour customer service window.
- **URL buttons**: Only full URLs are redacted as links. A relative suffix such as `99?key=example` remains visible as a template variable. Use synthetic values only.
