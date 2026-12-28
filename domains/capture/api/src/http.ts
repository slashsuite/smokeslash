import {
  CaptureStoreError,
  encodeRequest,
  type CaptureService,
  type Reply,
} from "@slashsuite/smokeslash-capture";
import { authenticate, isSyntheticToken, validateCredentials } from "./http-auth.ts";
import { calendarHttpAdapter, gmailHttpAdapter } from "./http-google.ts";
import { whatsappHttpAdapter } from "./http-whatsapp.ts";
import {
  DEFAULT_MAX_REQUEST_BYTES,
  googleHttpError,
  type CaptureHttpFake,
  type CaptureHttpFakeOptions,
  type HttpErrorSpec,
  type HttpProviderAdapter,
  type HttpRouteMatch,
  type TrustedCaptureContext,
} from "./http-types.ts";

export { isSyntheticToken };

const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7e]{1,256}$/;
const BASE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};
const UNAUTHENTICATED_HEADERS: Readonly<Record<string, string>> = {
  "www-authenticate": 'Bearer realm="smokeslash-synthetic"',
};

type MatchedRoute = Extract<HttpRouteMatch, { kind: "matched" }>;

export { createTrustedCaptureContext } from "./http-context.ts";

function validateAdapters(
  adapters: readonly HttpProviderAdapter[],
): readonly HttpProviderAdapter[] {
  if (adapters.length === 0) throw new Error("at least one HTTP provider adapter is required");
  const seen = new Set<string>();
  for (const adapter of adapters) {
    const name = adapter.provider.trim();
    if (!name || seen.has(name)) throw new Error("invalid or duplicate HTTP provider adapter");
    seen.add(name);
  }
  return adapters;
}

function jsonResponse(
  status: number,
  body: unknown,
  extraHeaders?: Readonly<Record<string, string>>,
): Response {
  const headers = new Headers(BASE_SECURITY_HEADERS);
  headers.set("content-type", "application/json; charset=utf-8");
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) headers.set(key, value);
  }
  return new Response(JSON.stringify(body), { status, headers: Object.fromEntries(headers) });
}

function errorResponse(error: HttpErrorSpec, adapter?: HttpProviderAdapter): Response {
  const formatted = adapter?.formatError ? adapter.formatError(error) : googleHttpError(error);
  return jsonResponse(formatted.status, formatted.body, error.headers);
}

function replyToResponse(reply: Reply, adapter: HttpProviderAdapter): Response {
  if (reply.kind === "timeout") {
    return errorResponse(
      {
        status: 504,
        code: "DEADLINE_EXCEEDED",
        reason: "backendError",
        message: "Simulated upstream timeout",
      },
      adapter,
    );
  }
  if (reply.response.status === 204 && reply.response.body === null) {
    return new Response(null, { status: 204, headers: BASE_SECURITY_HEADERS });
  }
  return jsonResponse(reply.response.status, reply.response.body);
}

function parseIdempotencyKey(
  request: Request,
): Readonly<{ ok: true; key?: string }> | Readonly<{ ok: false; error: HttpErrorSpec }> {
  const raw = request.headers.get("idempotency-key");
  if (raw === null) return { ok: true };
  const trimmed = raw.trim();
  if (!IDEMPOTENCY_KEY_PATTERN.test(trimmed)) {
    return {
      ok: false,
      error: {
        status: 400,
        code: "INVALID_ARGUMENT",
        reason: "invalidArgument",
        message: "Invalid Idempotency-Key header",
      },
    };
  }
  return { ok: true, key: trimmed };
}

function resolveRoute(
  adapters: readonly HttpProviderAdapter[],
  method: string,
  url: URL,
): Readonly<{ ok: true; adapter: HttpProviderAdapter; match: MatchedRoute }> | Response {
  let methodNotAllowed:
    | Readonly<{ adapter: HttpProviderAdapter; allow: readonly string[] }>
    | undefined;
  for (const adapter of adapters) {
    const match = adapter.match(method, url);
    if (match.kind === "matched") return { ok: true, adapter, match };
    if (match.kind === "error") return errorResponse(match.error, adapter);
    if (match.kind === "method_not_allowed" && !methodNotAllowed) {
      methodNotAllowed = { adapter, allow: match.allow };
    }
  }
  if (methodNotAllowed) {
    return errorResponse(
      {
        status: 405,
        code: "INVALID_ARGUMENT",
        reason: "methodNotAllowed",
        message: "Method Not Allowed",
        headers: { allow: methodNotAllowed.allow.join(", ") },
      },
      methodNotAllowed.adapter,
    );
  }
  return errorResponse({
    status: 404,
    code: "NOT_FOUND",
    reason: "notFound",
    message: "Not Found",
  });
}

type DispatchInput = Readonly<{
  capture: Pick<CaptureService, "accept">;
  context: TrustedCaptureContext;
  adapter: HttpProviderAdapter;
  provider: string;
  operation: string;
  payload: string;
}>;

async function dispatchToCapture({
  capture,
  context,
  adapter,
  provider,
  operation,
  payload,
}: DispatchInput): Promise<Response> {
  try {
    const envelope = await context.sign({
      operation: `${provider}.${operation}`,
      payload,
      messageId: crypto.randomUUID(),
    });
    const reply = await capture.accept({
      envelope,
      issuer: context.issuer,
      provider,
      operation,
      payload,
    });
    return replyToResponse(reply, adapter);
  } catch (error) {
    if (error instanceof CaptureStoreError) {
      return errorResponse(
        {
          status: 500,
          code: "INTERNAL",
          reason: "internalError",
          message: "Capture storage failed",
        },
        adapter,
      );
    }
    return errorResponse(
      {
        status: 403,
        code: "PERMISSION_DENIED",
        reason: "forbidden",
        message: "Capture context rejected",
      },
      adapter,
    );
  }
}

function parseUrl(rawUrl: string): URL | Response {
  try {
    return new URL(rawUrl);
  } catch {
    return errorResponse({
      status: 400,
      code: "INVALID_ARGUMENT",
      reason: "invalidArgument",
      message: "Invalid request URL",
    });
  }
}

type MatchedRequestInput = Readonly<{
  capture: Pick<CaptureService, "accept">;
  context: TrustedCaptureContext;
  routed: Readonly<{ adapter: HttpProviderAdapter; match: MatchedRoute }>;
  request: Request;
  url: URL;
  maxRequestBytes: number;
}>;

async function handleMatchedRequest({
  capture,
  context,
  routed,
  request,
  url,
  maxRequestBytes,
}: MatchedRequestInput): Promise<Response> {
  const idempotency = parseIdempotencyKey(request);
  if (!idempotency.ok) return errorResponse(idempotency.error, routed.adapter);

  const parsed = await routed.match.parse(request, url, maxRequestBytes);
  if (!parsed.ok) return errorResponse(parsed.error, routed.adapter);

  const operation = parsed.request.operation ?? routed.match.operation;
  if (!operation) {
    return errorResponse(
      {
        status: 400,
        code: "INVALID_ARGUMENT",
        reason: "invalidArgument",
        message: "Unable to resolve capture operation",
      },
      routed.adapter,
    );
  }

  const payload = encodeRequest({
    body: parsed.request.body,
    ...(parsed.request.resource !== undefined && { resource: parsed.request.resource }),
    ...(idempotency.key !== undefined && { idempotencyKey: idempotency.key }),
  });
  return dispatchToCapture({
    capture,
    context,
    adapter: routed.adapter,
    provider: routed.match.provider,
    operation,
    payload,
  });
}

export function createCaptureHttpFake(options: CaptureHttpFakeOptions): CaptureHttpFake {
  const credentials = validateCredentials(options.credentials);
  const adapters = validateAdapters(
    options.adapters ?? [gmailHttpAdapter, calendarHttpAdapter, whatsappHttpAdapter],
  );
  const maxRequestBytes = options.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
  if (!Number.isSafeInteger(maxRequestBytes) || maxRequestBytes <= 0) {
    throw new Error("invalid maxRequestBytes");
  }

  return {
    async handle(request: Request): Promise<Response> {
      const credential = await authenticate(request, credentials);
      if (!credential) {
        return errorResponse({
          status: 401,
          code: "UNAUTHENTICATED",
          reason: "authError",
          message: "Invalid Credentials",
          headers: UNAUTHENTICATED_HEADERS,
        });
      }
      const url = parseUrl(request.url);
      if (url instanceof Response) return url;

      const routed = resolveRoute(adapters, request.method.toUpperCase(), url);
      if (routed instanceof Response) return routed;
      if (!credential.providers.has(routed.match.provider)) {
        return errorResponse(
          {
            status: 403,
            code: "PERMISSION_DENIED",
            reason: "forbidden",
            message: "Synthetic credential is not authorized for this provider",
          },
          routed.adapter,
        );
      }

      return handleMatchedRequest({
        capture: options.capture,
        context: options.context,
        routed,
        request,
        url,
        maxRequestBytes,
      });
    },
  };
}
