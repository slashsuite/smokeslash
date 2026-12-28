import { MemoryStore, service, type Context } from "@slashsuite/smokeslash-workspaces";
import {
  captureService,
  encodeRequest,
  MemoryCaptureStore,
  type Provider,
  type Target,
} from "@slashsuite/smokeslash-capture";
import { whatsappProvider } from "../src/whatsapp.ts";

const whatsappTarget: Target = {
  application: "app",
  tenant: "one",
  scope: { kind: "smoke", workspaceId: "box", runId: "wa-run" },
};

const fixedNow = () => 1_735_236_000_000;

export async function setupWhatsAppCapture(provider: Provider = whatsappProvider) {
  const spaces = new MemoryStore(fixedNow);
  const store = new MemoryCaptureStore(spaces, fixedNow);
  const key = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
  const options = {
    now: fixedNow,
    store: spaces,
    replay: spaces,
    keys: { key: () => key },
    identity: {
      authorize: ({ actor }: { actor: string }) =>
        actor === "admin" ? ["inspect", "reveal"] : [actor],
    },
  };
  const workspaces = service({
    ...options,
    application: whatsappTarget.application,
    name: "capture",
  });
  const sender = service({ ...options, application: whatsappTarget.application, name: "sender" });
  const api = captureService({
    workspaces,
    now: fixedNow,
    store,
    providers: [provider],
    issuers: ["sender"],
    inspectors: ["inspect"],
    revealers: ["reveal"],
    retentionMs: 60_000,
  });
  function create(t: Target) {
    spaces.create(t, t.scope.kind === "smoke" ? fixedNow() + 200_000 : undefined);
    for (const actor of ["admin", "inspect", "reveal"]) spaces.membership(t, actor, true);
  }
  create(whatsappTarget);
  const request = { ...whatsappTarget, sessionId: "session", requestId: "request", actor: "admin" };
  const inspector = await workspaces.enter(request);
  const source = await sender.enter(request);
  async function sign(
    operation: "text" | "template" | "media",
    body: unknown,
    opts: { idempotencyKey?: string; resource?: string; context?: Context } = {},
  ) {
    const payload = encodeRequest({
      body,
      ...(opts.idempotencyKey !== undefined && { idempotencyKey: opts.idempotencyKey }),
      ...(opts.resource !== undefined && { resource: opts.resource }),
    });
    const envelope = await sender.send(opts.context ?? source, {
      audience: "capture",
      operation: `whatsapp.${operation}`,
      payload,
      keyId: "key",
      messageId: crypto.randomUUID(),
    });
    return { provider: "whatsapp", operation, issuer: "sender", payload, envelope };
  }
  return { api, sign, inspector, sender, workspaces, request, create };
}

export const syntheticWhatsApp = {
  textWithLink() {
    return {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "+15550100123",
      type: "text",
      text: {
        preview_url: true,
        body: "Verify your booking at https://example.invalid/wa?token=wa-secret-42.",
      },
    };
  },

  templateFull() {
    return {
      messaging_product: "whatsapp",
      to: "+15550100456",
      type: "template",
      template: {
        name: "order_receipt_v2",
        language: { code: "en_US", policy: "deterministic" },
        components: [
          {
            type: "header",
            parameters: [
              {
                type: "document",
                document: {
                  link: "https://example.invalid/docs/receipt-99.pdf?sig=secret-doc",
                  filename: "receipt-99.pdf",
                },
              },
            ],
          },
          {
            type: "body",
            parameters: [
              { type: "text", text: "Alice", parameter_name: "customer_name" },
              {
                type: "currency",
                currency: { fallback_value: "$19.99", code: "USD", amount_1000: 19990 },
              },
              { type: "date_time", date_time: { fallback_value: "Dec 26, 2026" } },
            ],
          },
          {
            type: "button",
            sub_type: "url",
            index: "0",
            parameters: [{ type: "text", text: "https://example.invalid/track/99?k=btn-secret" }],
          },
          {
            type: "button",
            sub_type: "quick_reply",
            index: 1,
            parameters: [{ type: "payload", payload: "CONFIRM_ORDER_99" }],
          },
          {
            type: "button",
            sub_type: "copy_code",
            index: "2",
            parameters: [{ type: "coupon_code", coupon_code: "SAVE20" }],
          },
        ],
      },
    };
  },

  mediaDocumentLink() {
    return {
      messaging_product: "whatsapp",
      to: "15550100789",
      type: "document",
      document: {
        link: "https://example.invalid/files/invoice.pdf?token=media-secret",
        caption: "Invoice ready at https://example.invalid/portal",
        filename: "invoice.pdf",
      },
    };
  },

  mediaImageId() {
    return {
      messaging_product: "whatsapp",
      to: "+15550100789",
      type: "image",
      image: {
        id: "media_img_12345",
        caption: "Preview image",
      },
    };
  },

  mediaAudioId() {
    return {
      messaging_product: "whatsapp",
      to: "15550100789",
      type: "audio",
      audio: { id: "media_aud_987" },
    };
  },

  mediaStickerLink() {
    return {
      messaging_product: "whatsapp",
      to: "15550100789",
      type: "sticker",
      sticker: { link: "https://example.invalid/stickers/wave.webp" },
    };
  },
};
