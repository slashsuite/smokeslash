import type { Decision, ProviderResponse } from "@slashsuite/smokeslash-capture";

export type WhatsAppMediaType = "image" | "document" | "audio" | "video" | "sticker";
export type WhatsAppStatusEvent = "sent" | "delivered" | "read" | "failed";

export type WhatsAppContact = Readonly<{
  input: string;
  wa_id: string;
}>;

export type WhatsAppMessageRef = Readonly<{
  id: string;
  message_status?: "accepted";
}>;

export type WhatsAppSendResponse = Readonly<{
  messaging_product: "whatsapp";
  contacts: readonly WhatsAppContact[];
  messages: readonly WhatsAppMessageRef[];
}>;

export type WhatsAppErrorData = Readonly<{
  messaging_product: "whatsapp";
  details: string;
}>;

export type WhatsAppErrorBody = Readonly<{
  error: Readonly<{
    message: string;
    type: "OAuthException";
    code: number;
    error_data: WhatsAppErrorData;
    fbtrace_id: string;
  }>;
}>;

export type WhatsAppWebhookStatus = Readonly<{
  id: string;
  status: WhatsAppStatusEvent;
  timestamp: string;
  recipient_id: string;
}>;

export type WhatsAppWebhookPayload = Readonly<{
  object: "whatsapp_business_account";
  entry: readonly Readonly<{
    id: string;
    changes: readonly Readonly<{
      field: "messages";
      value: Readonly<{
        messaging_product: "whatsapp";
        statuses: readonly WhatsAppWebhookStatus[];
      }>;
    }>[];
  }>[];
}>;

export type WhatsAppProviderOptions = Readonly<{
  nextId?: () => string;
  nextTraceId?: () => string;
}>;

export type WhatsAppAttachment = Readonly<{
  name: string;
  mediaType: string;
  size: number;
  sha256: string;
}>;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function randomBase64Url(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function randomWhatsAppId(): string {
  return `wamid.${randomBase64Url(24)}`;
}

export function randomTraceId(): string {
  return randomBase64Url(12);
}

export function whatsappError(
  status: number,
  code: number,
  details: string,
  fbtraceId: string,
): ProviderResponse {
  const message =
    code === 131000
      ? "Something went wrong"
      : `(#${code}) ${code === 131009 ? "Parameter value is not valid" : "Invalid parameter"}`;
  const body: WhatsAppErrorBody = {
    error: {
      message,
      type: "OAuthException",
      code,
      error_data: {
        messaging_product: "whatsapp",
        details,
      },
      fbtrace_id: fbtraceId,
    },
  };
  return { status, body };
}

export function rejectWhatsApp(
  code: number,
  details: string,
  nextTraceId: () => string,
): Extract<Decision, { accepted: false }> {
  return {
    accepted: false,
    reason: details,
    response: whatsappError(400, code, details, nextTraceId()),
  };
}
