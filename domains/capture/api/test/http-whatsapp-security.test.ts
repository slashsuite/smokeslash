import { afterEach, describe, expect, it, vi } from "vitest";
import type { Target } from "@slashsuite/smokeslash-capture";
import { whatsappProvider } from "../src/index.ts";
import { SYNTHETIC_TOKEN_PREFIX } from "../src/http-types.ts";
import { syntheticEmails } from "./fixtures.ts";
import {
  CALENDAR_TOKEN,
  defaultTarget,
  expectRecord,
  expectString,
  GMAIL_TOKEN,
  jsonReq,
  setupHttpCapture,
} from "./http-fixtures.ts";
import { syntheticWhatsApp } from "./whatsapp-fixtures.ts";

const WHATSAPP_TOKEN = `${SYNTHETIC_TOKEN_PREFIX}whatsapp_token_001`;
const WA_MESSAGES_URL = "https://graph.facebook.com/v21.0/10000000001/messages";

afterEach(() => {
  vi.restoreAllMocks();
});

async function setupWithWhatsApp() {
  const ctx = await setupHttpCapture([whatsappProvider]);
  const fake = ctx.makeFake(ctx.source, {
    credentials: [
      { token: GMAIL_TOKEN, providers: ["gmail"] },
      { token: CALENDAR_TOKEN, providers: ["calendar"] },
      { token: WHATSAPP_TOKEN, providers: ["whatsapp"] },
    ],
  });
  return { ...ctx, fake };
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
}

describe("capture HTTP fake: WhatsApp credential scoping, isolation, privacy, and no fetch", () => {
  it("formats synchronous transaction failures as WhatsApp server errors", async () => {
    const { fake, store } = await setupWithWhatsApp();
    vi.spyOn(store, "transact").mockImplementationOnce(() => {
      throw new Error("private store detail");
    });
    const response = await fake.handle(
      jsonReq(WA_MESSAGES_URL, { token: WHATSAPP_TOKEN, body: syntheticWhatsApp.textWithLink() }),
    );
    expect(response.status).toBe(500);
    const body: unknown = await response.json();
    expectWhatsAppError(body, 131000);
    expect(JSON.stringify(body)).not.toContain("private store detail");
  });

  it("enforces synthetic credential scoping and ignores caller scope overrides", async () => {
    const { fake, api, createWorkspace, enterFor, makeFake, inspector, advance } =
      await setupWithWhatsApp();

    const realLookingMetaToken = "EAAJSecretMetaProbeTokenMustNotEcho";
    const unauth = await fake.handle(
      jsonReq(WA_MESSAGES_URL, {
        token: realLookingMetaToken,
        body: syntheticWhatsApp.textWithLink(),
      }),
    );
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate")).toContain("Bearer");
    expect(await unauth.text()).not.toContain(realLookingMetaToken);

    const gmailOnWa = await fake.handle(
      jsonReq(WA_MESSAGES_URL, {
        token: GMAIL_TOKEN,
        body: syntheticWhatsApp.textWithLink(),
      }),
    );
    expect(gmailOnWa.status).toBe(403);
    const gmailOnWaText = await gmailOnWa.text();
    expect(gmailOnWaText).not.toContain(GMAIL_TOKEN);
    expectWhatsAppError(JSON.parse(gmailOnWaText), 10);

    const waOnGmail = await fake.handle(
      jsonReq("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        token: WHATSAPP_TOKEN,
        body: { raw: syntheticEmails.plainWithLink() },
      }),
    );
    expect(waOnGmail.status).toBe(403);
    expect(await waOnGmail.text()).not.toContain(WHATSAPP_TOKEN);

    const otherTarget: Target = {
      application: "app",
      tenant: "tenant-b",
      scope: { kind: "smoke", workspaceId: "ws-b", runId: "run-b" },
    };
    createWorkspace(otherTarget);
    const other = await enterFor(otherTarget);

    const spoofedRes = await fake.handle(
      jsonReq(
        `${WA_MESSAGES_URL}?tenant=tenant-b&workspaceId=ws-b&runId=run-b&operation=text&provider=gmail`,
        {
          token: WHATSAPP_TOKEN,
          headers: {
            "x-tenant-id": "tenant-b",
            "x-workspace-id": "ws-b",
            "x-run-id": "run-b",
            "x-capture-operation": "text",
          },
          body: {
            ...syntheticWhatsApp.templateFull(),
            operation: "text",
            tenant: "tenant-b",
          },
        },
      ),
    );
    expect(spoofedRes.status).toBe(200);

    const primaryEntries = await api.list(inspector, { provider: "whatsapp" });
    expect(primaryEntries).toHaveLength(1);
    expect(primaryEntries[0]?.operation).toBe("template");
    expect(await api.list(other.inspector, { provider: "whatsapp" })).toHaveLength(0);

    const live = await enterFor({
      application: "app",
      tenant: "tenant-a",
      scope: { kind: "live" },
    });
    const liveFake = makeFake(live.source, {
      credentials: [{ token: WHATSAPP_TOKEN, providers: ["whatsapp"] }],
    });
    const liveRes = await liveFake.handle(
      jsonReq(WA_MESSAGES_URL, {
        token: WHATSAPP_TOKEN,
        body: syntheticWhatsApp.textWithLink(),
      }),
    );
    expect(liveRes.status).toBe(403);
    expectWhatsAppError(await liveRes.json(), 10);

    advance(400_000);
    const expiredRes = await fake.handle(
      jsonReq(WA_MESSAGES_URL, {
        token: WHATSAPP_TOKEN,
        body: syntheticWhatsApp.textWithLink(),
      }),
    );
    expect(expiredRes.status).toBe(403);
    expectWhatsAppError(await expiredRes.json(), 10);
  });

  it("performs zero outbound fetch calls and redacts private URLs while gating reveal", async () => {
    const { fake, api, enterFor } = await setupWithWhatsApp();
    const inspectOnly = await enterFor(defaultTarget, "inspect");
    const revealOnly = await enterFor(defaultTarget, "reveal");

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("outbound fetch must never be called");
    });

    const textRes = await fake.handle(
      jsonReq(WA_MESSAGES_URL, {
        token: WHATSAPP_TOKEN,
        body: syntheticWhatsApp.textWithLink(),
      }),
    );
    expect(textRes.status).toBe(200);
    const textSerialized = await textRes.text();
    expect(textSerialized).not.toContain("wa-secret-42");
    expect(textSerialized).not.toContain("Verify your booking");
    expect(textSerialized).not.toContain(WHATSAPP_TOKEN);

    const templateRes = await fake.handle(
      jsonReq(WA_MESSAGES_URL, {
        token: WHATSAPP_TOKEN,
        body: syntheticWhatsApp.templateFull(),
      }),
    );
    expect(templateRes.status).toBe(200);
    const templateSerialized = await templateRes.text();
    expect(templateSerialized).not.toContain("secret-doc");
    expect(templateSerialized).not.toContain("btn-secret");
    expect(templateSerialized).not.toContain("Alice");
    expect(templateSerialized).not.toContain(WHATSAPP_TOKEN);

    const mediaRes = await fake.handle(
      jsonReq(WA_MESSAGES_URL, {
        token: WHATSAPP_TOKEN,
        body: syntheticWhatsApp.mediaDocumentLink(),
      }),
    );
    expect(mediaRes.status).toBe(200);
    const mediaSerialized = await mediaRes.text();
    expect(mediaSerialized).not.toContain("media-secret");
    expect(mediaSerialized).not.toContain("invoice.pdf");
    expect(mediaSerialized).not.toContain(WHATSAPP_TOKEN);

    expect(fetchSpy).not.toHaveBeenCalled();

    const listed = await api.list(inspectOnly.inspector, { provider: "whatsapp" });
    expect(listed).toHaveLength(3);
    for (const entry of listed) {
      const serialized = JSON.stringify(entry);
      expect(serialized).not.toContain("wa-secret-42");
      expect(serialized).not.toContain("secret-doc");
      expect(serialized).not.toContain("btn-secret");
      expect(serialized).not.toContain("media-secret");
      expect(serialized).not.toContain(WHATSAPP_TOKEN);
    }

    const textId = listed[0]?.id ?? "";
    const templateId = listed[1]?.id ?? "";
    const mediaId = listed[2]?.id ?? "";

    await expect(api.reveal(inspectOnly.inspector, textId, 0)).rejects.toThrow(/access denied/);
    await expect(api.reveal(inspectOnly.inspector, templateId, 0)).rejects.toThrow(/access denied/);
    await expect(api.reveal(inspectOnly.inspector, mediaId, 0)).rejects.toThrow(/access denied/);

    expect(await api.reveal(revealOnly.inspector, textId, 0)).toBe(
      "https://example.invalid/wa?token=wa-secret-42",
    );
    expect(await api.reveal(revealOnly.inspector, templateId, 0)).toBe(
      "https://example.invalid/docs/receipt-99.pdf?sig=secret-doc",
    );
    expect(await api.reveal(revealOnly.inspector, templateId, 1)).toBe(
      "https://example.invalid/track/99?k=btn-secret",
    );
    expect(await api.reveal(revealOnly.inspector, mediaId, 0)).toBe(
      "https://example.invalid/portal",
    );
    expect(await api.reveal(revealOnly.inspector, mediaId, 1)).toBe(
      "https://example.invalid/files/invoice.pdf?token=media-secret",
    );
  });
});
