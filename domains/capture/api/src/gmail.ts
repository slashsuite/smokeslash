import type {
  Capture,
  CaptureRequest,
  Decision,
  Provider,
  ProviderResponse,
} from "@slashsuite/smokeslash-capture";
import { decodeBase64Url, isValidEmailAddress, parseMimeMessage } from "./mime.ts";

const GMAIL_ID = /^[0-9a-f]{16}$/;
const DEFAULT_MAX_RAW_BYTES = 5 * 1024 * 1024;

export type GmailSendResponse = Readonly<{
  id: string;
  threadId: string;
  labelIds: readonly string[];
}>;

export type GmailErrorItem = Readonly<{
  message: string;
  domain: string;
  reason: string;
}>;

export type GmailErrorBody = Readonly<{
  error: Readonly<{
    code: number;
    message: string;
    errors: readonly GmailErrorItem[];
    status: string;
  }>;
}>;

export type GmailProviderOptions = Readonly<{
  maxRawBytes?: number;
  nextId?: () => string;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function gmailError(
  code: number,
  status: string,
  reason: string,
  message: string,
): ProviderResponse {
  const body: GmailErrorBody = {
    error: {
      code,
      message,
      errors: [{ message, domain: "global", reason }],
      status,
    },
  };
  return { status: code, body };
}

function reject(
  code: number,
  status: string,
  reason: string,
  message: string,
): Extract<Decision, { accepted: false }> {
  return {
    accepted: false,
    reason: message,
    response: gmailError(code, status, reason, message),
  };
}

function randomGmailId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return bytes.toHex();
}

function hasThread(history: readonly Capture[], threadId: string): boolean {
  for (const capture of history) {
    if (capture.outcome !== "accepted" && capture.outcome !== "timeout") continue;
    if (capture.response.status !== 200 || !isRecord(capture.response.body)) continue;
    if (capture.response.body["threadId"] === threadId) return true;
  }
  return false;
}

function validateUserId(resource: string | undefined): string | null {
  if (resource === undefined || resource === "me") return null;
  if (!isValidEmailAddress(resource.toLowerCase())) return "Invalid userId";
  return null;
}

function validateLabelIds(value: unknown): string | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    return "Invalid value for 'labelIds'";
  }
  return null;
}

function resolveThreadId(
  rawThreadId: unknown,
  history: readonly Capture[],
  messageId: string,
): { threadId: string } | Extract<Decision, { accepted: false }> {
  if (rawThreadId === undefined) return { threadId: messageId };
  if (typeof rawThreadId !== "string" || !GMAIL_ID.test(rawThreadId)) {
    return reject(400, "INVALID_ARGUMENT", "invalidArgument", "Invalid threadId");
  }
  if (!hasThread(history, rawThreadId)) {
    return reject(404, "NOT_FOUND", "notFound", "Requested entity was not found.");
  }
  return { threadId: rawThreadId };
}

function handleSend(
  request: CaptureRequest,
  history: readonly Capture[],
  maxRawBytes: number,
  nextId: () => string,
): Decision {
  const userErr = validateUserId(request.resource);
  if (userErr) return reject(400, "INVALID_ARGUMENT", "invalidArgument", userErr);

  if (!isRecord(request.body)) {
    return reject(400, "INVALID_ARGUMENT", "invalidArgument", "Request body must be a JSON object");
  }

  const labelErr = validateLabelIds(request.body["labelIds"]);
  if (labelErr) return reject(400, "INVALID_ARGUMENT", "invalidArgument", labelErr);

  const rawField = request.body["raw"];
  if (typeof rawField !== "string" || !rawField) {
    return reject(
      400,
      "INVALID_ARGUMENT",
      "invalidArgument",
      "'raw' RFC822 payload message string or uploading message via /upload/* URL required",
    );
  }

  const decoded = decodeBase64Url(rawField, maxRawBytes);
  if (!decoded.ok) {
    return reject(
      400,
      "INVALID_ARGUMENT",
      "invalidArgument",
      decoded.reason === "too_large" ? "Message size exceeds limit" : "Invalid value for 'raw'",
    );
  }

  const parsed = parseMimeMessage(decoded.bytes);
  if ("error" in parsed) {
    return reject(400, "INVALID_ARGUMENT", "invalidArgument", parsed.error);
  }

  const id = nextId();
  const thread = resolveThreadId(request.body["threadId"], history, id);
  if ("accepted" in thread) return thread;

  const body: GmailSendResponse = {
    id,
    threadId: thread.threadId,
    labelIds: ["SENT"],
  };
  return {
    accepted: true,
    message: {
      recipients: parsed.recipients,
      content: parsed.content,
      attachments: parsed.attachments,
      resource: thread.threadId,
    },
    response: { status: 200, body },
  };
}

export function createGmailProvider(options: GmailProviderOptions = {}): Provider {
  const maxRawBytes = options.maxRawBytes ?? DEFAULT_MAX_RAW_BYTES;
  if (!Number.isSafeInteger(maxRawBytes) || maxRawBytes <= 0) {
    throw new Error("invalid maxRawBytes");
  }
  const nextId = options.nextId ?? randomGmailId;
  return {
    name: "gmail",
    operations: ["send"],
    refusal: gmailError(503, "UNAVAILABLE", "backendError", "Backend Error"),
    handle(operation, request, history) {
      if (operation !== "send") {
        return reject(400, "INVALID_ARGUMENT", "invalidArgument", "Unsupported operation");
      }
      return handleSend(request, history, maxRawBytes, nextId);
    },
  };
}

export const gmailProvider: Provider = createGmailProvider();
