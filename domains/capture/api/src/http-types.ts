import type { CaptureService } from "@slashsuite/smokeslash-capture";

export const SYNTHETIC_TOKEN_PREFIX = "smokeslash_synthetic_";
export const DEFAULT_MAX_REQUEST_BYTES = 8 * 1024 * 1024;

type CaptureEnvelope = Parameters<CaptureService["accept"]>[0]["envelope"];

export type WorkspaceSender<TContext> = Readonly<{
  send(
    context: TContext,
    route: {
      audience: string;
      operation: string;
      payload: string;
      keyId: string;
      messageId: string;
    },
  ): Promise<CaptureEnvelope>;
}>;

export type TrustedCaptureContext = Readonly<{
  issuer: string;
  sign(
    input: Readonly<{
      operation: string;
      payload: string;
      messageId: string;
    }>,
  ): Promise<CaptureEnvelope>;
}>;

export type SyntheticCredential = Readonly<{
  token: string;
  providers: readonly string[];
}>;

export type HttpErrorSpec = Readonly<{
  status: number;
  code: string;
  reason: string;
  message: string;
  headers?: Readonly<Record<string, string>>;
}>;

type HttpParsedRequest = Readonly<{
  operation?: string;
  resource?: string;
  body: unknown;
}>;

export type HttpParseResult =
  | Readonly<{ ok: true; request: HttpParsedRequest }>
  | Readonly<{ ok: false; error: HttpErrorSpec }>;

export type HttpRouteMatch =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "method_not_allowed"; allow: readonly string[] }>
  | Readonly<{ kind: "error"; error: HttpErrorSpec }>
  | Readonly<{
      kind: "matched";
      provider: string;
      operation?: string;
      parse(request: Request, url: URL, maxRequestBytes: number): Promise<HttpParseResult>;
    }>;

export interface HttpProviderAdapter {
  readonly provider: string;
  match(method: string, url: URL): HttpRouteMatch;
  formatError?(error: HttpErrorSpec): Readonly<{ status: number; body: unknown }>;
}

export type CaptureHttpFakeOptions = Readonly<{
  capture: Pick<CaptureService, "accept">;
  context: TrustedCaptureContext;
  credentials: readonly SyntheticCredential[];
  adapters?: readonly HttpProviderAdapter[];
  maxRequestBytes?: number;
}>;

export type CaptureHttpFake = Readonly<{
  handle(request: Request): Promise<Response>;
}>;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function googleHttpError(error: HttpErrorSpec): Readonly<{ status: number; body: unknown }> {
  return {
    status: error.status,
    body: {
      error: {
        code: error.status,
        message: error.message,
        errors: [{ message: error.message, domain: "global", reason: error.reason }],
        status: error.code,
      },
    },
  };
}

export function decodePathSegment(raw: string, label: string): string | HttpErrorSpec {
  if (!raw) {
    return {
      status: 400,
      code: "INVALID_ARGUMENT",
      reason: "invalidArgument",
      message: `Invalid ${label}`,
    };
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return {
      status: 400,
      code: "INVALID_ARGUMENT",
      reason: "invalidArgument",
      message: `Invalid ${label}`,
    };
  }
  if (!decoded || decoded.includes("/") || decoded.includes("\0")) {
    return {
      status: 400,
      code: "INVALID_ARGUMENT",
      reason: "invalidArgument",
      message: `Invalid ${label}`,
    };
  }
  return decoded;
}

export function isJsonContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  const mediaType = contentType.split(";", 1)[0]?.trim().toLowerCase();
  return mediaType === "application/json";
}

export async function readBoundedText(
  request: Request,
  maxBytes: number,
): Promise<Readonly<{ ok: true; text: string }> | Readonly<{ ok: false; error: HttpErrorSpec }>> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const parsedLength = Number(declared);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      return {
        ok: false,
        error: {
          status: 413,
          code: "INVALID_ARGUMENT",
          reason: "requestTooLarge",
          message: "Request body exceeds maximum allowed size",
        },
      };
    }
  }

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await request.arrayBuffer());
  } catch {
    return {
      ok: false,
      error: {
        status: 400,
        code: "INVALID_ARGUMENT",
        reason: "invalidArgument",
        message: "Unable to read request body",
      },
    };
  }

  if (bytes.byteLength > maxBytes) {
    return {
      ok: false,
      error: {
        status: 413,
        code: "INVALID_ARGUMENT",
        reason: "requestTooLarge",
        message: "Request body exceeds maximum allowed size",
      },
    };
  }

  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { ok: true, text };
  } catch {
    return {
      ok: false,
      error: {
        status: 400,
        code: "INVALID_ARGUMENT",
        reason: "invalidArgument",
        message: "Request body must be valid UTF-8",
      },
    };
  }
}

export async function parseRequiredJsonBody(
  request: Request,
  maxBytes: number,
): Promise<Readonly<{ ok: true; body: unknown }> | Readonly<{ ok: false; error: HttpErrorSpec }>> {
  if (!isJsonContentType(request.headers.get("content-type"))) {
    return {
      ok: false,
      error: {
        status: 415,
        code: "INVALID_ARGUMENT",
        reason: "unsupportedMediaType",
        message: "Content-Type must be application/json",
      },
    };
  }

  const read = await readBoundedText(request, maxBytes);
  if (!read.ok) return read;
  if (!read.text.trim()) {
    return {
      ok: false,
      error: {
        status: 400,
        code: "INVALID_ARGUMENT",
        reason: "invalidArgument",
        message: "Request body must be valid JSON",
      },
    };
  }

  try {
    const body: unknown = JSON.parse(read.text);
    return { ok: true, body };
  } catch {
    return {
      ok: false,
      error: {
        status: 400,
        code: "INVALID_ARGUMENT",
        reason: "invalidArgument",
        message: "Request body must be valid JSON",
      },
    };
  }
}
