import { isWhatsAppMediaType } from "./whatsapp-media.ts";
import { randomTraceId, type WhatsAppErrorBody } from "./whatsapp-types.ts";
import {
  decodePathSegment,
  isPlainObject,
  parseRequiredJsonBody,
  type HttpErrorSpec,
  type HttpParseResult,
  type HttpProviderAdapter,
  type HttpRouteMatch,
} from "./http-types.ts";

const WHATSAPP_MESSAGES_PATH = /^\/v[1-9][0-9]?\.[0-9]\/([^/]+)\/messages$/;

function whatsappErrorCode(error: HttpErrorSpec): number {
  if (error.status === 401) return 190;
  if (error.status === 403) return 10;
  if (error.status >= 500) return 131000;
  if (error.reason === "invalidParameterValue") return 131009;
  return 100;
}

function whatsappHttpError(
  error: HttpErrorSpec,
): Readonly<{ status: number; body: WhatsAppErrorBody }> {
  return {
    status: error.status,
    body: {
      error: {
        message: error.message,
        type: "OAuthException",
        code: whatsappErrorCode(error),
        error_data: {
          messaging_product: "whatsapp",
          details: error.message,
        },
        fbtrace_id: randomTraceId(),
      },
    },
  };
}

function resolveWhatsAppOperation(
  body: Record<string, unknown>,
): "text" | "template" | "media" | null {
  const msgType = body["type"];
  if (msgType === undefined || msgType === "text") return "text";
  if (msgType === "template") return "template";
  if (isWhatsAppMediaType(msgType)) return "media";
  return null;
}

function matchWhatsApp(method: string, url: URL): HttpRouteMatch {
  const match = WHATSAPP_MESSAGES_PATH.exec(url.pathname);
  if (!match) return { kind: "none" };
  if (method !== "POST") {
    return { kind: "method_not_allowed", allow: ["POST"] };
  }
  const phoneNumberId = decodePathSegment(match[1] ?? "", "phone-number-id");
  if (typeof phoneNumberId !== "string") return { kind: "error", error: phoneNumberId };

  return {
    kind: "matched",
    provider: "whatsapp",
    async parse(request, _url, maxRequestBytes): Promise<HttpParseResult> {
      const parsed = await parseRequiredJsonBody(request, maxRequestBytes);
      if (!parsed.ok) return parsed;
      if (!isPlainObject(parsed.body)) {
        return {
          ok: false,
          error: {
            status: 400,
            code: "INVALID_ARGUMENT",
            reason: "invalidArgument",
            message: "Request body must be a JSON object",
          },
        };
      }
      const operation = resolveWhatsAppOperation(parsed.body);
      if (!operation) {
        return {
          ok: false,
          error: {
            status: 400,
            code: "INVALID_ARGUMENT",
            reason: "invalidParameterValue",
            message:
              "Unsupported WhatsApp message type; expected 'text', 'template', 'image', 'document', 'audio', 'video', or 'sticker'",
          },
        };
      }
      return {
        ok: true,
        request: {
          operation,
          resource: phoneNumberId,
          body: parsed.body,
        },
      };
    },
  };
}

export const whatsappHttpAdapter: HttpProviderAdapter = {
  provider: "whatsapp",
  match: matchWhatsApp,
  formatError: whatsappHttpError,
};
