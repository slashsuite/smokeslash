import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createWhatsAppProvider, whatsappProvider } from "../src/index.ts";
import { setupWhatsAppCapture as setup, syntheticWhatsApp } from "./whatsapp-fixtures.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readSendBody(body: unknown) {
  if (!isRecord(body)) throw new Error("expected object body");
  const { messaging_product, contacts, messages } = body;
  if (
    messaging_product !== "whatsapp" ||
    !Array.isArray(contacts) ||
    !Array.isArray(messages) ||
    !isRecord(messages[0]) ||
    typeof messages[0]["id"] !== "string"
  ) {
    throw new Error("invalid WhatsApp send response");
  }
  return { messaging_product, contacts, messages, firstId: messages[0]["id"] };
}

it("accepts WhatsApp text sends, normalizes wa_id, redacts links and never calls fetch", async () => {
  const { api, sign, inspector, workspaces, request } = await setup();

  const reply = await api.accept(
    await sign("text", syntheticWhatsApp.textWithLink(), { resource: "106540352242922" }),
  );
  expect(reply.kind).toBe("response");
  if (reply.kind !== "response") throw new Error("expected response");

  expect(reply.response.status).toBe(200);
  const body = readSendBody(reply.response.body);
  expect(body.messaging_product).toBe("whatsapp");
  expect(body.contacts).toEqual([{ input: "+15550100123", wa_id: "15550100123" }]);
  expect(body.messages).toHaveLength(1);
  expect(body.firstId).toMatch(/^wamid\.[A-Za-z0-9_-]{32}$/);
  expect(JSON.stringify(reply.response)).not.toContain("wa-secret-42");
  expect(JSON.stringify(reply.response)).not.toContain("example.invalid");

  expect(await api.list(inspector, { provider: "whatsapp", operation: "text" })).toMatchObject([
    {
      id: reply.captureId,
      outcome: "accepted",
      message: {
        recipients: ["15550100123"],
        content: "Verify your booking at [link:0].",
        attachments: [],
        resource: body.firstId,
      },
    },
  ]);

  const revealer = await workspaces.enter({ ...request, actor: "reveal" });
  expect(await api.reveal(revealer, reply.captureId, 0)).toBe(
    "https://example.invalid/wa?token=wa-secret-42",
  );
});

it("accepts text messages with omitted type, reply context and opaque callback data", async () => {
  const provider = createWhatsAppProvider({ nextId: () => "wamid.SYNTHETIC_TEXT_0001" });
  const { api, sign } = await setup(provider);

  const reply = await api.accept(
    await sign("text", {
      messaging_product: "whatsapp",
      to: "15550100123",
      context: { message_id: "wamid.PRIOR_MSG_0000" },
      biz_opaque_callback_data: "smoke-correlation-id",
      text: { body: "Reply text" },
    }),
  );
  expect(reply).toMatchObject({
    kind: "response",
    response: {
      status: 200,
      body: {
        messaging_product: "whatsapp",
        contacts: [{ input: "15550100123", wa_id: "15550100123" }],
        messages: [{ id: "wamid.SYNTHETIC_TEXT_0001" }],
      },
    },
  });
});

it("accepts template messages with header media, body params and buttons, and redacts URLs", async () => {
  const provider = createWhatsAppProvider({ nextId: () => "wamid.SYNTHETIC_TPL_0001" });
  const { api, sign, inspector, workspaces, request } = await setup(provider);

  const reply = await api.accept(await sign("template", syntheticWhatsApp.templateFull()));
  expect(reply).toMatchObject({
    kind: "response",
    response: {
      status: 200,
      body: {
        messaging_product: "whatsapp",
        contacts: [{ input: "+15550100456", wa_id: "15550100456" }],
        messages: [{ id: "wamid.SYNTHETIC_TPL_0001", message_status: "accepted" }],
      },
    },
  });
  if (reply.kind !== "response") throw new Error("expected response");

  const expectedHash = createHash("sha256")
    .update(
      "whatsapp:document:link:https://example.invalid/docs/receipt-99.pdf?sig=secret-doc",
      "utf8",
    )
    .digest("hex");

  expect(await api.list(inspector, { provider: "whatsapp", operation: "template" })).toMatchObject([
    {
      id: reply.captureId,
      outcome: "accepted",
      message: {
        recipients: ["15550100456"],
        content: "template:order_receipt_v2 (en_US)",
        template: {
          name: "order_receipt_v2",
          language: "en_US",
          variables: [
            "[link:0]",
            "Alice",
            "$19.99",
            "Dec 26, 2026",
            "[link:1]",
            "CONFIRM_ORDER_99",
            "SAVE20",
          ],
        },
        attachments: [
          {
            name: "receipt-99.pdf",
            mediaType: "application/pdf",
            size: 0,
            sha256: expectedHash,
          },
        ],
        resource: "wamid.SYNTHETIC_TPL_0001",
      },
    },
  ]);

  const revealer = await workspaces.enter({ ...request, actor: "reveal" });
  expect(await api.reveal(revealer, reply.captureId, 0)).toBe(
    "https://example.invalid/docs/receipt-99.pdf?sig=secret-doc",
  );
  expect(await api.reveal(revealer, reply.captureId, 1)).toBe(
    "https://example.invalid/track/99?k=btn-secret",
  );
});

it("accepts media messages (link and id) across document, image, audio, video and sticker without fetching", async () => {
  const { api, sign, inspector, workspaces, request } = await setup();

  const docReply = await api.accept(await sign("media", syntheticWhatsApp.mediaDocumentLink()));
  await api.accept(await sign("media", syntheticWhatsApp.mediaImageId()));
  await api.accept(await sign("media", syntheticWhatsApp.mediaAudioId()));
  await api.accept(await sign("media", syntheticWhatsApp.mediaStickerLink()));
  await api.accept(
    await sign("media", {
      messaging_product: "whatsapp",
      to: "15550100789",
      type: "video",
      video: { id: "vid_001", caption: "Demo clip" },
    }),
  );

  const rows = await api.list(inspector, { provider: "whatsapp", operation: "media" });
  expect(rows).toHaveLength(5);
  expect(rows[0]?.message).toMatchObject({
    recipients: ["15550100789"],
    content: "Invoice ready at [link:0]\n[link:1]",
    attachments: [{ name: "invoice.pdf", mediaType: "application/pdf", size: 0 }],
  });
  expect(rows[1]?.message).toMatchObject({
    content: "Preview image",
    attachments: [{ name: "image-media_img_12345", mediaType: "image/*", size: 0 }],
  });
  expect(rows[2]?.message).toMatchObject({
    content: "audio:media_aud_987",
    attachments: [{ name: "audio-media_aud_987", mediaType: "audio/*", size: 0 }],
  });
  expect(rows[3]?.message).toMatchObject({
    content: "sticker: [link:0]",
    attachments: [{ name: "sticker", mediaType: "image/webp", size: 0 }],
  });
  expect(rows[4]?.message).toMatchObject({
    content: "Demo clip",
    attachments: [{ name: "video-vid_001", mediaType: "video/*", size: 0 }],
  });

  if (docReply.kind !== "response") throw new Error("expected response");
  const revealer = await workspaces.enter({ ...request, actor: "reveal" });
  expect(await api.reveal(revealer, docReply.captureId, 0)).toBe("https://example.invalid/portal");
  expect(await api.reveal(revealer, docReply.captureId, 1)).toBe(
    "https://example.invalid/files/invoice.pdf?token=media-secret",
  );
});

it("supports idempotency, conflict refusal, injected 503 refusal, timeout recovery and status callbacks", async () => {
  const provider = createWhatsAppProvider({ nextId: () => "wamid.SYNTHETIC_FLOW_01" });
  const { api, sign, inspector } = await setup(provider);
  const body = syntheticWhatsApp.textWithLink();

  expect(whatsappProvider.handle("reaction", { body: {} }, [], 1)).toMatchObject({
    accepted: false,
    response: { status: 400, body: { error: { code: 100 } } },
  });

  await api.inject(inspector, { provider: "whatsapp", operation: "text", kind: "refuse" });
  expect(await api.accept(await sign("text", body, { idempotencyKey: "wa-k1" }))).toMatchObject({
    response: { status: 503, body: { error: { code: 131000, type: "OAuthException" } } },
  });

  await api.inject(inspector, { provider: "whatsapp", operation: "text", kind: "timeout" });
  expect(await api.accept(await sign("text", body, { idempotencyKey: "wa-k1" }))).toMatchObject({
    kind: "timeout",
  });

  const recovered = await api.accept(await sign("text", body, { idempotencyKey: "wa-k1" }));
  expect(recovered).toMatchObject({ kind: "response", response: { status: 200 } });
  const dup = await api.accept(await sign("text", body, { idempotencyKey: "wa-k1" }));
  expect(dup).toMatchObject({
    kind: "response",
    response: recovered.kind === "response" ? recovered.response : undefined,
  });
  expect(
    await api.accept(
      await sign(
        "text",
        { messaging_product: "whatsapp", to: "+15550100123", type: "text", text: { body: "diff" } },
        { idempotencyKey: "wa-k1" },
      ),
    ),
  ).toMatchObject({ kind: "response", response: { status: 409 } });

  if (recovered.kind !== "response") throw new Error("expected response");
  const webhook = await api.callback(inspector, recovered.captureId, "delivered");
  expect(webhook).toEqual({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "0",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              statuses: [
                {
                  id: "wamid.SYNTHETIC_FLOW_01",
                  status: "delivered",
                  timestamp: "1735236000",
                  recipient_id: "15550100123",
                },
              ],
            },
          },
        ],
      },
    ],
  });
  await expect(api.callback(inspector, recovered.captureId, "unknown")).rejects.toThrow(
    /unsupported status event/,
  );
});

it("keeps link path secrets out of attachment names and rejects links that evade redaction", async () => {
  const { api, sign, inspector } = await setup();
  await Promise.all(
    [
      "https:example.invalid/private",
      "https://example.invalid/a b?sig=private",
      "https://example.invalid/a](private",
      "https://example.invalid/private",
    ].map(async (link) => {
      const reply = await api.accept(
        await sign("media", { ...syntheticWhatsApp.mediaStickerLink(), sticker: { link } }),
      );
      expect(reply).toMatchObject({
        response: { status: link === "https://example.invalid/private" ? 200 : 400 },
      });
    }),
  );
  expect(JSON.stringify(await api.list(inspector, {}))).not.toContain("private");
});
