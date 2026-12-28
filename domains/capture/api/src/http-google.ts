import {
  decodePathSegment,
  googleHttpError,
  isJsonContentType,
  isPlainObject,
  parseRequiredJsonBody,
  readBoundedText,
  type HttpErrorSpec,
  type HttpParseResult,
  type HttpProviderAdapter,
  type HttpRouteMatch,
} from "./http-types.ts";

const GMAIL_SEND_PATH = /^\/gmail\/v1\/users\/([^/]+)\/messages\/send$/;
const CALENDAR_CREATE_PATH = /^\/calendar\/v3\/calendars\/([^/]+)\/events$/;
const CALENDAR_EVENT_PATH = /^\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)$/;

function mergeSendUpdates(
  body: unknown,
  url: URL,
): Readonly<{ ok: true; body: unknown }> | Readonly<{ ok: false; error: HttpErrorSpec }> {
  const queryValue = url.searchParams.get("sendUpdates");
  if (queryValue === null) return { ok: true, body };
  if (body === null || body === undefined) {
    return { ok: true, body: { sendUpdates: queryValue } };
  }
  if (!isPlainObject(body)) return { ok: true, body };
  const existing = body["sendUpdates"];
  if (existing !== undefined && existing !== queryValue) {
    return {
      ok: false,
      error: {
        status: 400,
        code: "INVALID_ARGUMENT",
        reason: "invalid",
        message: "Conflicting sendUpdates parameter",
      },
    };
  }
  return { ok: true, body: { ...body, sendUpdates: queryValue } };
}

async function parseOptionalDeleteBody(
  request: Request,
  url: URL,
  maxBytes: number,
): Promise<Readonly<{ ok: true; body: unknown }> | Readonly<{ ok: false; error: HttpErrorSpec }>> {
  const read = await readBoundedText(request, maxBytes);
  if (!read.ok) return read;
  if (!read.text.trim()) {
    return mergeSendUpdates(null, url);
  }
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
  let parsed: unknown;
  try {
    parsed = JSON.parse(read.text);
  } catch {
    return {
      ok: false,
      error: {
        status: 400,
        code: "INVALID_ARGUMENT",
        reason: "invalid",
        message: "Request body must be valid JSON",
      },
    };
  }
  return mergeSendUpdates(parsed, url);
}

function matchGmail(method: string, url: URL): HttpRouteMatch {
  const sendMatch = GMAIL_SEND_PATH.exec(url.pathname);
  if (!sendMatch) return { kind: "none" };
  if (method !== "POST") {
    return { kind: "method_not_allowed", allow: ["POST"] };
  }
  if (url.searchParams.has("uploadType")) {
    return {
      kind: "error",
      error: {
        status: 400,
        code: "INVALID_ARGUMENT",
        reason: "invalidArgument",
        message: "Only simple JSON upload is supported; uploadType is not allowed",
      },
    };
  }
  const userId = decodePathSegment(sendMatch[1] ?? "", "userId");
  if (typeof userId !== "string") return { kind: "error", error: userId };
  return {
    kind: "matched",
    provider: "gmail",
    operation: "send",
    async parse(request, _url, maxRequestBytes): Promise<HttpParseResult> {
      const parsed = await parseRequiredJsonBody(request, maxRequestBytes);
      if (!parsed.ok) return parsed;
      return { ok: true, request: { resource: userId, body: parsed.body } };
    },
  };
}

function matchCalendarCreate(method: string, rawCalendarId: string): HttpRouteMatch {
  if (method !== "POST") {
    return { kind: "method_not_allowed", allow: ["POST"] };
  }
  const calendarId = decodePathSegment(rawCalendarId, "calendarId");
  if (typeof calendarId !== "string") return { kind: "error", error: calendarId };
  return {
    kind: "matched",
    provider: "calendar",
    operation: "create",
    async parse(request, url, maxRequestBytes): Promise<HttpParseResult> {
      const parsed = await parseRequiredJsonBody(request, maxRequestBytes);
      if (!parsed.ok) return parsed;
      const merged = mergeSendUpdates(parsed.body, url);
      if (!merged.ok) return merged;
      return { ok: true, request: { resource: calendarId, body: merged.body } };
    },
  };
}

function matchCalendarEvent(
  method: string,
  rawCalendarId: string,
  rawEventId: string,
): HttpRouteMatch {
  if (method !== "PUT" && method !== "DELETE") {
    return { kind: "method_not_allowed", allow: ["PUT", "DELETE"] };
  }
  const calendarId = decodePathSegment(rawCalendarId, "calendarId");
  if (typeof calendarId !== "string") return { kind: "error", error: calendarId };
  const eventId = decodePathSegment(rawEventId, "eventId");
  if (typeof eventId !== "string") return { kind: "error", error: eventId };
  const resource = `${calendarId}/${eventId}`;
  if (method === "PUT") {
    return {
      kind: "matched",
      provider: "calendar",
      operation: "update",
      async parse(request, url, maxRequestBytes): Promise<HttpParseResult> {
        const parsed = await parseRequiredJsonBody(request, maxRequestBytes);
        if (!parsed.ok) return parsed;
        const merged = mergeSendUpdates(parsed.body, url);
        if (!merged.ok) return merged;
        return { ok: true, request: { resource, body: merged.body } };
      },
    };
  }
  return {
    kind: "matched",
    provider: "calendar",
    operation: "cancel",
    async parse(request, url, maxRequestBytes): Promise<HttpParseResult> {
      const parsed = await parseOptionalDeleteBody(request, url, maxRequestBytes);
      if (!parsed.ok) return parsed;
      return { ok: true, request: { resource, body: parsed.body } };
    },
  };
}

function matchCalendar(method: string, url: URL): HttpRouteMatch {
  const createMatch = CALENDAR_CREATE_PATH.exec(url.pathname);
  if (createMatch) return matchCalendarCreate(method, createMatch[1] ?? "");

  const eventMatch = CALENDAR_EVENT_PATH.exec(url.pathname);
  if (eventMatch) return matchCalendarEvent(method, eventMatch[1] ?? "", eventMatch[2] ?? "");

  return { kind: "none" };
}

export const gmailHttpAdapter: HttpProviderAdapter = {
  provider: "gmail",
  match: matchGmail,
  formatError: googleHttpError,
};

export const calendarHttpAdapter: HttpProviderAdapter = {
  provider: "calendar",
  match: matchCalendar,
  formatError: googleHttpError,
};
