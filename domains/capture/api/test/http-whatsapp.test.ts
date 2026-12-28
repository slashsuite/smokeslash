import { describe, expect, it } from "vitest";
import { whatsappHttpAdapter, whatsappProvider } from "../src/index.ts";
import { SYNTHETIC_TOKEN_PREFIX } from "../src/http-types.ts";
import { syntheticEmails } from "./fixtures.ts";
import { syntheticEvents } from "./calendar-fixtures.ts";
import {
  CALENDAR_TOKEN,
  expectRecord,
  expectString,
  GMAIL_TOKEN,
  jsonReq,
  setupHttpCapture,
} from "./http-fixtures.ts";
import { syntheticWhatsApp } from "./whatsapp-fixtures.ts";

const WHATSAPP_TOKEN = `${SYNTHETIC_TOKEN_PREFIX}whatsapp_token_001`;
const WA_MESSAGES_URL = "https://graph.facebook.com/v21.0/10000000001/messages";

async function setupWithWhatsApp(opts: { maxRequestBytes?: number } = {}) {
  const ctx = await setupHttpCapture([whatsappProvider]);
  const fake = ctx.makeFake(ctx.source, {
    credentials: [
      { token: GMAIL_TOKEN, providers: ["gmail"] },
      { token: CALENDAR_TOKEN, providers: ["calendar"] },
      { token: WHATSAPP_TOKEN, providers: ["whatsapp"] },
    ],
    ...(opts.maxRequestBytes !== undefined && { maxRequestBytes: opts.maxRequestBytes }),
  });
  return { ...ctx, fake };
}

function expectFirstMessage(body: Record<string, unknown>): Record<string, unknown> {
  const messages = body["messages"];
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new Error("expected non-empty messages array");
  }
  return expectRecord(messages[0]);
}

function expectWhatsAppError(body: unknown, expectedCode: number): void {
  const root = expectRecord(body);
  const error = expectRecord(root["error"]);
  expect(error["type"]).toBe("OAuthException");
  expect(error["code"]).toBe(expectedCode);
  expect(expectString(error["message"]).length).toBeGreaterThan(0);
  expect(expectString(error["fbtrace_id"]).length).toBeGreaterThan(0);
  const data = expectRecord(error["error_data"]);
  expect(data["messaging_product"]).toBe("whatsapp");
  expect(expectString(data["details"]).length).toBeGreaterThan(0);
}

describe("capture HTTP fake: WhatsApp routing, errors, and retries", () => {
  it("exports whatsappHttpAdapter and routes text, template, and media via default adapters while preserving Google paths", async () => {
    expect(whatsappHttpAdapter.provider).toBe("whatsapp");
    const { fake, api, inspector } = await setupWithWhatsApp();

    const textRes = await fake.handle(
      jsonReq(WA_MESSAGES_URL, {
        token: WHATSAPP_TOKEN,
        body: syntheticWhatsApp.textWithLink(),
      }),
    );
    expect(textRes.status).toBe(200);
    expect(textRes.headers.get("cache-control")).toBe("no-store");
    expect(textRes.headers.get("x-content-type-options")).toBe("nosniff");
    const textBody = expectRecord(await textRes.json());
    expect(textBody["messaging_product"]).toBe("whatsapp");
    expect(textBody["contacts"]).toEqual([{ input: "+15550100123", wa_id: "15550100123" }]);
    expect(expectString(expectFirstMessage(textBody)["id"])).toMatch(/^wamid\./);

    const omittedTypeRes = await fake.handle(
      jsonReq("https://graph.facebook.com/v22.0/10000000002/messages", {
        token: WHATSAPP_TOKEN,
        body: {
          messaging_product: "whatsapp",
          to: "+15550100124",
          text: { body: "Default text message without explicit type" },
        },
      }),
    );
    expect(omittedTypeRes.status).toBe(200);

    const templateRes = await fake.handle(
      jsonReq(WA_MESSAGES_URL, {
        token: WHATSAPP_TOKEN,
        body: syntheticWhatsApp.templateFull(),
      }),
    );
    expect(templateRes.status).toBe(200);
    expect(expectFirstMessage(expectRecord(await templateRes.json()))["message_status"]).toBe(
      "accepted",
    );

    const mediaPayloads = [
      syntheticWhatsApp.mediaDocumentLink(),
      syntheticWhatsApp.mediaImageId(),
      syntheticWhatsApp.mediaAudioId(),
      syntheticWhatsApp.mediaStickerLink(),
      {
        messaging_product: "whatsapp",
        to: "+15550100789",
        type: "video",
        video: { link: "https://example.invalid/clips/demo.mp4", caption: "Demo video" },
      },
    ];
    const mediaResponses = await Promise.all(
      mediaPayloads.map((payload) =>
        fake.handle(jsonReq(WA_MESSAGES_URL, { token: WHATSAPP_TOKEN, body: payload })),
      ),
    );
    for (const res of mediaResponses) expect(res.status).toBe(200);

    const gmailRes = await fake.handle(
      jsonReq("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        token: GMAIL_TOKEN,
        body: { raw: syntheticEmails.plainWithLink() },
      }),
    );
    expect(gmailRes.status).toBe(200);

    const calRes = await fake.handle(
      jsonReq("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
        token: CALENDAR_TOKEN,
        body: syntheticEvents.allDay,
      }),
    );
    expect(calRes.status).toBe(200);

    const waEntries = await api.list(inspector, { provider: "whatsapp" });
    expect(waEntries.map((entry) => entry.operation)).toEqual([
      "text",
      "text",
      "template",
      "media",
      "media",
      "media",
      "media",
      "media",
    ]);
    expect(waEntries[2]?.message?.template?.name).toBe("order_receipt_v2");
    // Promise.all preserves request order, but concurrent captures can finish in any order.
    const [invoice] = mediaResponses;
    if (!invoice) throw new Error("missing invoice response");
    const invoiceId = expectString(expectFirstMessage(expectRecord(await invoice.json()))["id"]);
    const capturedInvoice = waEntries.find((entry) => entry.message?.resource === invoiceId);
    expect(capturedInvoice?.message?.attachments[0]?.name).toBe("invoice.pdf");
  });

  it("returns Meta OAuthException error envelopes for unsupported types, invalid inputs, bad paths, methods, and limits", async () => {
    const { fake } = await setupWithWhatsApp({ maxRequestBytes: 256 });

    const unsupportedType = await fake.handle(
      jsonReq(WA_MESSAGES_URL, {
        token: WHATSAPP_TOKEN,
        body: {
          messaging_product: "whatsapp",
          to: "+15550100123",
          type: "interactive",
          interactive: { type: "button" },
        },
      }),
    );
    expect(unsupportedType.status).toBe(400);
    expectWhatsAppError(await unsupportedType.json(), 131009);

    const nonObject = await fake.handle(
      jsonReq(WA_MESSAGES_URL, { token: WHATSAPP_TOKEN, body: ["not", "an", "object"] }),
    );
    expect(nonObject.status).toBe(400);
    expectWhatsAppError(await nonObject.json(), 100);

    const badPhoneId = await fake.handle(
      jsonReq("https://graph.facebook.com/v21.0/not-digits/messages", {
        token: WHATSAPP_TOKEN,
        body: {
          messaging_product: "whatsapp",
          to: "+15550100123",
          type: "text",
          text: { body: "hello" },
        },
      }),
    );
    expect(badPhoneId.status).toBe(400);
    expectWhatsAppError(await badPhoneId.json(), 100);

    const encodedSlash = await fake.handle(
      jsonReq("https://graph.facebook.com/v21.0/1000%2F0001/messages", {
        token: WHATSAPP_TOKEN,
        body: { messaging_product: "whatsapp", to: "+15550100123", text: { body: "hi" } },
      }),
    );
    expect(encodedSlash.status).toBe(400);
    expectWhatsAppError(await encodedSlash.json(), 100);

    const badMethod = await fake.handle(
      jsonReq(WA_MESSAGES_URL, { method: "GET", token: WHATSAPP_TOKEN }),
    );
    expect(badMethod.status).toBe(405);
    expect(badMethod.headers.get("allow")).toBe("POST");
    expectWhatsAppError(await badMethod.json(), 100);

    const unknownUrls = [
      "https://graph.facebook.com/v21.0/10000000001/media",
      "https://graph.facebook.com/v0.0/10000000001/messages",
      "https://graph.facebook.com/v21/10000000001/messages",
      "https://graph.facebook.com/10000000001/messages",
    ];
    const unknownResponses = await Promise.all(
      unknownUrls.map((url) => fake.handle(jsonReq(url, { token: WHATSAPP_TOKEN, body: {} }))),
    );
    for (const res of unknownResponses) expect(res.status).toBe(404);

    const wrongMediaType = await fake.handle(
      jsonReq(WA_MESSAGES_URL, {
        token: WHATSAPP_TOKEN,
        headers: { "content-type": "text/plain" },
        body: "plain text",
      }),
    );
    expect(wrongMediaType.status).toBe(415);
    expectWhatsAppError(await wrongMediaType.json(), 100);

    const invalidJson = await fake.handle(
      jsonReq(WA_MESSAGES_URL, { token: WHATSAPP_TOKEN, body: "{broken" }),
    );
    expect(invalidJson.status).toBe(400);
    expectWhatsAppError(await invalidJson.json(), 100);

    const tooLarge = await fake.handle(
      jsonReq(WA_MESSAGES_URL, {
        token: WHATSAPP_TOKEN,
        body: {
          messaging_product: "whatsapp",
          to: "+15550100123",
          type: "text",
          text: { body: "x".repeat(400) },
        },
      }),
    );
    expect(tooLarge.status).toBe(413);
    expectWhatsAppError(await tooLarge.json(), 100);

    const badIdemKey = await fake.handle(
      jsonReq(WA_MESSAGES_URL, {
        token: WHATSAPP_TOKEN,
        headers: { "idempotency-key": "invalid key with spaces" },
        body: { messaging_product: "whatsapp", to: "+15550100123", text: { body: "hi" } },
      }),
    );
    expect(badIdemKey.status).toBe(400);
    expectWhatsAppError(await badIdemKey.json(), 100);
  });

  it("supports Idempotency-Key retries after timeout, 409 conflicts, and retry after injected refuse", async () => {
    const { fake, api, inspector } = await setupWithWhatsApp();

    await api.inject(inspector, { provider: "whatsapp", operation: "text", kind: "timeout" });
    const reqInit = {
      token: WHATSAPP_TOKEN,
      headers: { "idempotency-key": "idem-wa-001" },
      body: syntheticWhatsApp.textWithLink(),
    };

    const timedOut = await fake.handle(jsonReq(WA_MESSAGES_URL, reqInit));
    expect(timedOut.status).toBe(504);
    expectWhatsAppError(await timedOut.json(), 131000);

    const replayed = await fake.handle(jsonReq(WA_MESSAGES_URL, reqInit));
    expect(replayed.status).toBe(200);
    const replayedId = expectString(expectFirstMessage(expectRecord(await replayed.json()))["id"]);

    const conflict = await fake.handle(
      jsonReq(WA_MESSAGES_URL, {
        token: WHATSAPP_TOKEN,
        headers: { "idempotency-key": "idem-wa-001" },
        body: {
          messaging_product: "whatsapp",
          to: "+15550100123",
          type: "text",
          text: { body: "Different body for same key" },
        },
      }),
    );
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({
      error: { message: "Idempotency key conflict", type: "OAuthException" },
    });

    const textEntries = await api.list(inspector, {
      provider: "whatsapp",
      idempotencyKey: "idem-wa-001",
    });
    expect(textEntries.map((entry) => entry.outcome)).toEqual(["timeout", "duplicate", "refused"]);
    expect(textEntries[0]?.message?.resource).toBe(replayedId);

    await api.inject(inspector, { provider: "whatsapp", operation: "template", kind: "refuse" });
    const refuseReqInit = {
      token: WHATSAPP_TOKEN,
      headers: { "idempotency-key": "idem-wa-template-001" },
      body: syntheticWhatsApp.templateFull(),
    };

    const refused = await fake.handle(jsonReq(WA_MESSAGES_URL, refuseReqInit));
    expect(refused.status).toBe(503);
    expectWhatsAppError(await refused.json(), 131000);

    const recovered = await fake.handle(jsonReq(WA_MESSAGES_URL, refuseReqInit));
    expect(recovered.status).toBe(200);
  });
});
