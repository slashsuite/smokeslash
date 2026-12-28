import type { Capture, CaptureRequest, Decision, Provider } from "@slashsuite/smokeslash-capture";
import { formatMediaContent, isWhatsAppMediaType, validateMediaObject } from "./whatsapp-media.ts";
import { validateTemplateObject } from "./whatsapp-template.ts";
import {
  isRecord,
  randomTraceId,
  randomWhatsAppId,
  rejectWhatsApp,
  whatsappError,
  type WhatsAppProviderOptions,
  type WhatsAppSendResponse,
  type WhatsAppStatusEvent,
  type WhatsAppWebhookPayload,
} from "./whatsapp-types.ts";

const PHONE_NUMBER_ID_RE = /^[0-9]{1,32}$/;
const RECIPIENT_RE = /^\+?[1-9][0-9]{6,14}$/;
const WAMID_RE = /^wamid\.[A-Za-z0-9+/=_-]{8,128}$/;
const MAX_TEXT_BODY_LENGTH = 4096;
const MAX_OPAQUE_DATA_LENGTH = 512;
const STATUS_EVENTS = new Set<string>(["sent", "delivered", "read", "failed"]);

export type {
  WhatsAppAttachment,
  WhatsAppContact,
  WhatsAppErrorBody,
  WhatsAppErrorData,
  WhatsAppMediaType,
  WhatsAppMessageRef,
  WhatsAppProviderOptions,
  WhatsAppSendResponse,
  WhatsAppStatusEvent,
  WhatsAppWebhookPayload,
  WhatsAppWebhookStatus,
} from "./whatsapp-types.ts";

type Envelope = Readonly<{
  inputTo: string;
  waId: string;
  body: Record<string, unknown>;
}>;

function validateOptionalEnvelopeFields(
  body: Record<string, unknown>,
): { code: number; details: string } | null {
  if (body["recipient_type"] !== undefined && body["recipient_type"] !== "individual") {
    return { code: 131009, details: "Field 'recipient_type' must be 'individual'" };
  }
  const contextErr = validateContext(body["context"]);
  if (contextErr) return contextErr;
  const opaque = body["biz_opaque_callback_data"];
  if (
    opaque !== undefined &&
    (typeof opaque !== "string" || opaque.length > MAX_OPAQUE_DATA_LENGTH)
  ) {
    return {
      code: 131009,
      details: `Field 'biz_opaque_callback_data' must be a string up to ${MAX_OPAQUE_DATA_LENGTH} characters`,
    };
  }
  return null;
}

function validateEnvelope(
  request: CaptureRequest,
  nextTraceId: () => string,
): Envelope | Extract<Decision, { accepted: false }> {
  if (request.resource !== undefined && !PHONE_NUMBER_ID_RE.test(request.resource)) {
    return rejectWhatsApp(100, "Invalid phone_number_id resource", nextTraceId);
  }
  if (!isRecord(request.body)) {
    return rejectWhatsApp(100, "Request body must be a JSON object", nextTraceId);
  }
  const { body } = request;
  if (body["messaging_product"] !== "whatsapp") {
    return rejectWhatsApp(100, "Field 'messaging_product' must be 'whatsapp'", nextTraceId);
  }
  const to = body["to"];
  if (typeof to !== "string" || !RECIPIENT_RE.test(to)) {
    return rejectWhatsApp(
      131009,
      "Field 'to' must be a valid E.164 phone number (7-15 digits, optional leading '+')",
      nextTraceId,
    );
  }
  const optErr = validateOptionalEnvelopeFields(body);
  if (optErr) return rejectWhatsApp(optErr.code, optErr.details, nextTraceId);

  const waId = to.startsWith("+") ? to.slice(1) : to;
  return { inputTo: to, waId, body };
}

function validateContext(raw: unknown): { code: number; details: string } | null {
  if (raw === undefined) return null;
  if (!isRecord(raw)) {
    return { code: 100, details: "Field 'context' must be an object" };
  }
  const messageId = raw["message_id"];
  if (typeof messageId !== "string" || !WAMID_RE.test(messageId)) {
    return { code: 131009, details: "Field 'context.message_id' must be a valid wamid" };
  }
  return null;
}

function buildSuccess(
  envelope: Envelope,
  wamid: string,
  isTemplate: boolean,
): WhatsAppSendResponse {
  return {
    messaging_product: "whatsapp",
    contacts: [{ input: envelope.inputTo, wa_id: envelope.waId }],
    messages: [isTemplate ? { id: wamid, message_status: "accepted" } : { id: wamid }],
  };
}

function handleText(envelope: Envelope, nextId: () => string, nextTraceId: () => string): Decision {
  const msgType = envelope.body["type"];
  if (msgType !== undefined && msgType !== "text") {
    return rejectWhatsApp(100, "Text operation requires type 'text'", nextTraceId);
  }
  const textObj = envelope.body["text"];
  if (!isRecord(textObj)) {
    return rejectWhatsApp(100, "Missing or invalid 'text' object", nextTraceId);
  }
  const textBody = textObj["body"];
  if (
    typeof textBody !== "string" ||
    textBody.trim().length === 0 ||
    textBody.length > MAX_TEXT_BODY_LENGTH
  ) {
    return rejectWhatsApp(
      131009,
      `Field 'text.body' must be a non-empty string up to ${MAX_TEXT_BODY_LENGTH} characters`,
      nextTraceId,
    );
  }
  if (textObj["preview_url"] !== undefined && typeof textObj["preview_url"] !== "boolean") {
    return rejectWhatsApp(131009, "Field 'text.preview_url' must be a boolean", nextTraceId);
  }
  const wamid = nextId();
  return {
    accepted: true,
    message: {
      recipients: [envelope.waId],
      content: textBody,
      attachments: [],
      resource: wamid,
    },
    response: { status: 200, body: buildSuccess(envelope, wamid, false) },
  };
}

function handleTemplate(
  envelope: Envelope,
  nextId: () => string,
  nextTraceId: () => string,
): Decision {
  if (envelope.body["type"] !== "template") {
    return rejectWhatsApp(100, "Template operation requires type 'template'", nextTraceId);
  }
  const parsed = validateTemplateObject(envelope.body["template"]);
  if ("code" in parsed) {
    return rejectWhatsApp(parsed.code, parsed.details, nextTraceId);
  }
  const wamid = nextId();
  return {
    accepted: true,
    message: {
      recipients: [envelope.waId],
      content: `template:${parsed.name} (${parsed.language})`,
      template: {
        name: parsed.name,
        language: parsed.language,
        variables: parsed.variables,
      },
      attachments: parsed.attachments,
      resource: wamid,
    },
    response: { status: 200, body: buildSuccess(envelope, wamid, true) },
  };
}

function handleMedia(
  envelope: Envelope,
  nextId: () => string,
  nextTraceId: () => string,
): Decision {
  const msgType = envelope.body["type"];
  if (!isWhatsAppMediaType(msgType)) {
    return rejectWhatsApp(
      131009,
      "Media operation requires type 'image', 'document', 'audio', 'video', or 'sticker'",
      nextTraceId,
    );
  }
  const parsed = validateMediaObject(msgType, envelope.body[msgType], true);
  if ("code" in parsed) {
    return rejectWhatsApp(parsed.code, parsed.details, nextTraceId);
  }
  const wamid = nextId();
  return {
    accepted: true,
    message: {
      recipients: [envelope.waId],
      content: formatMediaContent(parsed),
      attachments: [parsed.attachment],
      resource: wamid,
    },
    response: { status: 200, body: buildSuccess(envelope, wamid, false) },
  };
}

function isStatusEvent(event: string): event is WhatsAppStatusEvent {
  return STATUS_EVENTS.has(event);
}

function readFirstStringField(list: unknown, key: string): string | undefined {
  if (!Array.isArray(list)) return undefined;
  const first: unknown = list[0];
  if (!isRecord(first)) return undefined;
  const val = first[key];
  return typeof val === "string" ? val : undefined;
}

function extractCallbackTarget(
  capture: Capture,
): { messageId: string; recipientId: string } | null {
  if (capture.message?.resource && capture.message.recipients[0]) {
    return { messageId: capture.message.resource, recipientId: capture.message.recipients[0] };
  }
  if (capture.response.status !== 200 || !isRecord(capture.response.body)) return null;
  const messageId = readFirstStringField(capture.response.body["messages"], "id");
  const recipientId = readFirstStringField(capture.response.body["contacts"], "wa_id");
  return messageId && recipientId ? { messageId, recipientId } : null;
}

function buildStatusCallback(capture: Capture, event: string, now: number): WhatsAppWebhookPayload {
  if (!isStatusEvent(event)) {
    throw new Error("unsupported status event");
  }
  const target = extractCallbackTarget(capture);
  if (!target) {
    throw new Error("cannot emit status callback for unaccepted capture");
  }
  return {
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
                  id: target.messageId,
                  status: event,
                  timestamp: String(Math.floor(now / 1000)),
                  recipient_id: target.recipientId,
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

export function createWhatsAppProvider(options: WhatsAppProviderOptions = {}): Provider {
  const nextId = options.nextId ?? randomWhatsAppId;
  const nextTraceId = options.nextTraceId ?? randomTraceId;
  return {
    name: "whatsapp",
    operations: ["text", "template", "media"],
    refusal: whatsappError(503, 131000, "Service temporarily unavailable", "refusal-trace"),
    handle(operation, request) {
      if (operation !== "text" && operation !== "template" && operation !== "media") {
        return rejectWhatsApp(100, "Unsupported operation", nextTraceId);
      }
      const envelope = validateEnvelope(request, nextTraceId);
      if ("accepted" in envelope) return envelope;
      if (operation === "text") return handleText(envelope, nextId, nextTraceId);
      if (operation === "template") return handleTemplate(envelope, nextId, nextTraceId);
      return handleMedia(envelope, nextId, nextTraceId);
    },
    callback(capture, event, now) {
      return buildStatusCallback(capture, event, now);
    },
  };
}

export const whatsappProvider: Provider = createWhatsAppProvider();
