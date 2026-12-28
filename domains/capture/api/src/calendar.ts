import type {
  Capture,
  CaptureRequest,
  Decision,
  Provider,
  ProviderResponse,
} from "@slashsuite/smokeslash-capture";
import { isValidEmailAddress } from "./mime.ts";
import type {
  CalendarAttendeeResponse,
  CalendarErrorBody,
  CalendarEventDateTime,
  CalendarEventResponse,
  CalendarProviderOptions,
  ValidatedEventInput,
} from "./calendar-types.ts";
import {
  isRecord,
  isValidEventId,
  parseCreateResource,
  parseEventResource,
  validateCancelBody,
  validateEventBody,
} from "./calendar-validate.ts";

const BASE32HEX_ALPHABET = "0123456789abcdefghijklmnopqrstuv";
const DEFAULT_PRIMARY_EMAIL = "primary@calendar.invalid";
const WHEN_LINE = /\nWhen: \d{4}-\d{2}-\d{2}/;

type EventRecord = Readonly<{
  cancelled: boolean;
  event: CalendarEventResponse;
  summary?: string;
}>;

function calendarError(
  code: number,
  status: string,
  reason: string,
  message: string,
): ProviderResponse {
  const body: CalendarErrorBody = {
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
    response: calendarError(code, status, reason, message),
  };
}

function randomCalendarEventId(): string {
  const bytes = new Uint8Array(26);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) out += BASE32HEX_ALPHABET[byte & 31];
  return out;
}

function isCalendarEventResponse(body: unknown): body is CalendarEventResponse {
  return (
    isRecord(body) &&
    body["kind"] === "calendar#event" &&
    typeof body["id"] === "string" &&
    typeof body["created"] === "string" &&
    typeof body["iCalUID"] === "string" &&
    typeof body["sequence"] === "number"
  );
}

function extractSummaryFromContent(content: string | undefined): string | undefined {
  if (!content || !content.startsWith("Summary: ")) return undefined;
  const match = WHEN_LINE.exec(content);
  if (!match) return undefined;
  return content.slice("Summary: ".length, match.index);
}

function isWriteCapture(capture: Capture): boolean {
  return (
    (capture.operation === "create" || capture.operation === "update") &&
    capture.response.status === 200
  );
}

function applyHistoryEntry(events: Map<string, EventRecord>, capture: Capture): void {
  const key = capture.message?.resource;
  if (!key) return;
  if (capture.operation === "cancel" && capture.response.status === 204) {
    const prior = events.get(key);
    if (prior) events.set(key, { ...prior, cancelled: true });
    return;
  }
  if (!isWriteCapture(capture) || !isCalendarEventResponse(capture.response.body)) return;
  const summary = extractSummaryFromContent(capture.message?.content);
  events.set(key, {
    cancelled: false,
    event: capture.response.body,
    ...(summary !== undefined && { summary }),
  });
}

function reconstructState(history: readonly Capture[]): Map<string, EventRecord> {
  const events = new Map<string, EventRecord>();
  for (const capture of history) {
    if (capture.outcome === "accepted" || capture.outcome === "timeout") {
      applyHistoryEntry(events, capture);
    }
  }
  return events;
}

function formatDateTime(point: CalendarEventDateTime): string {
  return "date" in point ? point.date : point.dateTime;
}

function formatEventContent(input: ValidatedEventInput): string {
  const lines: string[] = [];
  if (input.summary) lines.push(`Summary: ${input.summary}`);
  lines.push(`When: ${formatDateTime(input.start)} to ${formatDateTime(input.end)}`);
  if (input.location) lines.push(`Location: ${input.location}`);
  if (input.description) lines.push(`Description: ${input.description}`);
  return lines.join("\n");
}

function attendeeEmails(attendees: readonly CalendarAttendeeResponse[] | undefined): string[] {
  if (!attendees) return [];
  return attendees.map((attendee) => attendee.email);
}

function buildEventResponse(params: {
  id: string;
  input: ValidatedEventInput;
  created: string;
  updated: string;
  sequence: number;
  organizerEmail: string;
  iCalUID: string;
}): CalendarEventResponse {
  const { id, input, created, updated, sequence, organizerEmail, iCalUID } = params;
  const person = { email: organizerEmail, self: true };
  return {
    kind: "calendar#event",
    etag: `"${id}-${sequence}"`,
    id,
    status: input.status,
    created,
    updated,
    creator: person,
    organizer: person,
    start: input.start,
    end: input.end,
    iCalUID,
    sequence,
    ...(input.attendees.length > 0 && { attendees: input.attendees }),
    eventType: "default",
  };
}

function handleCreate(
  request: CaptureRequest,
  events: ReadonlyMap<string, EventRecord>,
  now: number,
  config: { primaryEmail: string; nextId: () => string },
): Decision {
  const target = parseCreateResource(request.resource);
  if ("error" in target) return reject(400, "INVALID_ARGUMENT", "invalid", target.error);

  const input = validateEventBody(request.body, undefined);
  if ("error" in input) {
    return reject(400, "INVALID_ARGUMENT", input.reason ?? "invalid", input.error);
  }

  const id = input.id ?? config.nextId();
  if (!isValidEventId(id)) return reject(400, "INVALID_ARGUMENT", "invalid", "Invalid event id");

  const resourceKey = `${target.calendarId}/${id}`;
  if (events.has(resourceKey)) {
    return reject(409, "ALREADY_EXISTS", "duplicate", "The requested identifier already exists.");
  }

  const timestamp = new Date(now).toISOString();
  const organizerEmail = target.calendarId === "primary" ? config.primaryEmail : target.calendarId;
  const body = buildEventResponse({
    id,
    input,
    created: timestamp,
    updated: timestamp,
    sequence: 0,
    organizerEmail,
    iCalUID: `${id}@calendar.invalid`,
  });
  return {
    accepted: true,
    message: {
      recipients: attendeeEmails(input.attendees),
      content: formatEventContent(input),
      attachments: [],
      resource: resourceKey,
    },
    response: { status: 200, body },
  };
}

function handleUpdate(
  request: CaptureRequest,
  events: ReadonlyMap<string, EventRecord>,
  now: number,
): Decision {
  const target = parseEventResource(request.resource);
  if ("error" in target) return reject(400, "INVALID_ARGUMENT", "invalid", target.error);

  const resourceKey = `${target.calendarId}/${target.eventId}`;
  const existing = events.get(resourceKey);
  if (!existing) return reject(404, "NOT_FOUND", "notFound", "Not Found");
  if (existing.cancelled) {
    return reject(410, "FAILED_PRECONDITION", "deleted", "Resource has been deleted");
  }

  const fallbackStatus = existing.event.status === "tentative" ? "tentative" : "confirmed";
  const input = validateEventBody(request.body, target.eventId, fallbackStatus);
  if ("error" in input) {
    return reject(400, "INVALID_ARGUMENT", input.reason ?? "invalid", input.error);
  }

  const body = buildEventResponse({
    id: existing.event.id,
    input,
    created: existing.event.created,
    updated: new Date(now).toISOString(),
    sequence: existing.event.sequence + 1,
    organizerEmail: existing.event.organizer.email,
    iCalUID: existing.event.iCalUID,
  });
  return {
    accepted: true,
    message: {
      recipients: attendeeEmails(input.attendees),
      content: formatEventContent(input),
      attachments: [],
      resource: resourceKey,
    },
    response: { status: 200, body },
  };
}

function handleCancel(request: CaptureRequest, events: ReadonlyMap<string, EventRecord>): Decision {
  const target = parseEventResource(request.resource);
  if ("error" in target) return reject(400, "INVALID_ARGUMENT", "invalid", target.error);

  const bodyErr = validateCancelBody(request.body);
  if (bodyErr) return reject(400, "INVALID_ARGUMENT", "invalid", bodyErr);

  const resourceKey = `${target.calendarId}/${target.eventId}`;
  const existing = events.get(resourceKey);
  if (!existing) return reject(404, "NOT_FOUND", "notFound", "Not Found");
  if (existing.cancelled) {
    return reject(410, "FAILED_PRECONDITION", "deleted", "Resource has been deleted");
  }

  const label = existing.summary
    ? `Cancelled: ${existing.summary}`
    : `Cancelled event ${existing.event.id}`;
  return {
    accepted: true,
    message: {
      recipients: attendeeEmails(existing.event.attendees),
      content: label,
      attachments: [],
      resource: resourceKey,
    },
    response: { status: 204, body: null },
  };
}

export function createCalendarProvider(options: CalendarProviderOptions = {}): Provider {
  const primaryEmail = (options.primaryEmail ?? DEFAULT_PRIMARY_EMAIL).trim().toLowerCase();
  if (!isValidEmailAddress(primaryEmail)) throw new Error("invalid primaryEmail");
  const nextId = options.nextId ?? randomCalendarEventId;
  return {
    name: "calendar",
    operations: ["create", "update", "cancel"],
    refusal: calendarError(503, "UNAVAILABLE", "backendError", "Backend Error"),
    handle(operation, request, history, now) {
      const events = reconstructState(history);
      if (operation === "create") {
        return handleCreate(request, events, now, { primaryEmail, nextId });
      }
      if (operation === "update") return handleUpdate(request, events, now);
      if (operation === "cancel") return handleCancel(request, events);
      return reject(400, "INVALID_ARGUMENT", "invalid", "Unsupported operation");
    },
  };
}

export const calendarProvider: Provider = createCalendarProvider();
