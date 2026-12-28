import { expect, it } from "vitest";
import { createWhatsAppProvider } from "../src/whatsapp.ts";
import { setupWhatsAppCapture as setup, syntheticWhatsApp } from "./whatsapp-fixtures.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readErrorDetails(body: unknown): string {
  if (
    !isRecord(body) ||
    !isRecord(body["error"]) ||
    !isRecord(body["error"]["error_data"]) ||
    typeof body["error"]["error_data"]["details"] !== "string"
  ) {
    throw new Error("missing error details");
  }
  return body["error"]["error_data"]["details"];
}

function wa(fields: Record<string, unknown>) {
  return { messaging_product: "whatsapp", to: "15550100123", ...fields };
}

type Case = Readonly<{
  label: string;
  op: "text" | "template" | "media";
  body: unknown;
  resource?: string;
  code: number;
  pattern: RegExp;
}>;

const cases: readonly Case[] = [
  { label: "non-object body", op: "text", body: null, code: 100, pattern: /JSON object/ },
  {
    label: "invalid phone_number_id",
    op: "text",
    body: syntheticWhatsApp.textWithLink(),
    resource: "abc-123",
    code: 100,
    pattern: /phone_number_id/,
  },
  {
    label: "wrong messaging_product",
    op: "text",
    body: { messaging_product: "sms", to: "15550100123", text: { body: "hi" } },
    code: 100,
    pattern: /messaging_product/,
  },
  {
    label: "invalid recipient_type",
    op: "text",
    body: wa({ recipient_type: "group", text: { body: "hi" } }),
    code: 131009,
    pattern: /recipient_type/,
  },
  {
    label: "invalid to",
    op: "text",
    body: { messaging_product: "whatsapp", to: "00123", text: { body: "hi" } },
    code: 131009,
    pattern: /E\.164/,
  },
  {
    label: "invalid context.message_id",
    op: "text",
    body: wa({ context: { message_id: "bad-id" }, text: { body: "hi" } }),
    code: 131009,
    pattern: /wamid/,
  },
  {
    label: "mismatched type on text",
    op: "text",
    body: wa({ type: "image", text: { body: "hi" } }),
    code: 100,
    pattern: /type 'text'/,
  },
  {
    label: "empty text.body",
    op: "text",
    body: wa({ type: "text", text: { body: "   " } }),
    code: 131009,
    pattern: /text\.body/,
  },
  {
    label: "oversized text.body",
    op: "text",
    body: wa({ type: "text", text: { body: "a".repeat(4097) } }),
    code: 131009,
    pattern: /4096/,
  },
  {
    label: "non-boolean preview_url",
    op: "text",
    body: wa({ type: "text", text: { body: "hi", preview_url: "yes" } }),
    code: 131009,
    pattern: /preview_url/,
  },
  {
    label: "invalid template name",
    op: "template",
    body: wa({ type: "template", template: { name: "Bad-Name", language: { code: "en_US" } } }),
    code: 131009,
    pattern: /Template 'name'/,
  },
  {
    label: "invalid template language",
    op: "template",
    body: wa({ type: "template", template: { name: "ok_tpl", language: { code: "123" } } }),
    code: 131009,
    pattern: /language 'code'/,
  },
  {
    label: "invalid currency code",
    op: "template",
    body: wa({
      type: "template",
      template: {
        name: "ok_tpl",
        language: { code: "en" },
        components: [
          {
            type: "body",
            parameters: [
              {
                type: "currency",
                currency: { fallback_value: "$1", code: "us", amount_1000: 1000 },
              },
            ],
          },
        ],
      },
    }),
    code: 131009,
    pattern: /ISO 4217/,
  },
  {
    label: "button wrong param type",
    op: "template",
    body: wa({
      type: "template",
      template: {
        name: "ok_tpl",
        language: { code: "en" },
        components: [
          {
            type: "button",
            sub_type: "url",
            index: "0",
            parameters: [{ type: "payload", payload: "x" }],
          },
        ],
      },
    }),
    code: 131009,
    pattern: /URL button/,
  },
  {
    label: "media missing id and link",
    op: "media",
    body: wa({ type: "image", image: {} }),
    code: 100,
    pattern: /exactly one/,
  },
  {
    label: "media both id and link",
    op: "media",
    body: wa({ type: "image", image: { id: "img1", link: "https://example.invalid/a.png" } }),
    code: 100,
    pattern: /exactly one/,
  },
  {
    label: "media non-http link",
    op: "media",
    body: wa({ type: "image", image: { link: "file:///etc/passwd" } }),
    code: 131009,
    pattern: /http or https/,
  },
  {
    label: "caption on audio",
    op: "media",
    body: wa({ type: "audio", audio: { id: "a1", caption: "nope" } }),
    code: 131009,
    pattern: /does not support 'caption'/,
  },
  {
    label: "caption on sticker",
    op: "media",
    body: wa({ type: "sticker", sticker: { id: "s1", caption: "nope" } }),
    code: 131009,
    pattern: /does not support 'caption'/,
  },
  {
    label: "filename on image",
    op: "media",
    body: wa({ type: "image", image: { id: "i1", filename: "a.png" } }),
    code: 131009,
    pattern: /does not support 'filename'/,
  },
  {
    label: "path traversal filename",
    op: "media",
    body: wa({ type: "document", document: { id: "d1", filename: "../secret.pdf" } }),
    code: 131009,
    pattern: /Invalid document 'filename'/,
  },
  {
    label: "unsupported media type",
    op: "media",
    body: wa({ type: "location", location: {} }),
    code: 131009,
    pattern: /Media operation requires/,
  },
];

it.each(cases)(
  "rejects $label with Meta Graph API 400 error",
  async ({ op, body, resource, code, pattern }) => {
    const provider = createWhatsAppProvider({ nextTraceId: () => "trace-test-001" });
    const { api, sign } = await setup(provider);
    const reply = await api.accept(await sign(op, body, resource ? { resource } : {}));
    expect(reply).toMatchObject({
      kind: "response",
      response: {
        status: 400,
        body: {
          error: {
            type: "OAuthException",
            code,
            error_data: { messaging_product: "whatsapp" },
            fbtrace_id: "trace-test-001",
          },
        },
      },
    });
    if (reply.kind !== "response") throw new Error("expected response");
    expect(readErrorDetails(reply.response.body)).toMatch(pattern);
  },
);
