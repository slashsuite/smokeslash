import { isValidEmailAddress } from "./mime.ts";
import type {
  CalendarAttendeeResponse,
  CalendarAttendeeResponseStatus,
  CalendarEventDateTime,
  CalendarResourceTarget,
  ValidatedEventInput,
} from "./calendar-types.ts";

const EVENT_ID = /^[a-v0-9]{5,1024}$/;
const RFC3339_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const RFC3339_DATETIME =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;
const RESPONSE_STATUSES = new Set(["needsAction", "declined", "tentative", "accepted"]);
const MUTABLE_STATUSES = new Set(["confirmed", "tentative"]);
const SEND_UPDATES = new Set(["all", "externalOnly", "none"]);
const MAX_SUMMARY_LENGTH = 1024;
const MAX_LOCATION_LENGTH = 1024;
const MAX_DESCRIPTION_LENGTH = 8192;

type ParsedPoint = Readonly<{
  kind: "date" | "dateTime";
  ms: number;
  value: CalendarEventDateTime;
}>;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidCalendarId(value: string): boolean {
  return value === "primary" || isValidEmailAddress(value.toLowerCase());
}

export function isValidEventId(value: string): boolean {
  return EVENT_ID.test(value);
}

export function parseCreateResource(
  resource: string | undefined,
): { calendarId: string } | { error: string } {
  if (resource === undefined || resource === "primary") return { calendarId: "primary" };
  if (!isValidCalendarId(resource)) return { error: "Invalid calendarId" };
  return { calendarId: resource.toLowerCase() };
}

export function parseEventResource(
  resource: string | undefined,
): CalendarResourceTarget | { error: string } {
  if (!resource) return { error: "Missing eventId in resource" };
  const slash = resource.indexOf("/");
  if (slash === -1) {
    if (!isValidEventId(resource)) return { error: "Invalid eventId" };
    return { calendarId: "primary", eventId: resource };
  }
  if (resource.indexOf("/", slash + 1) !== -1) return { error: "Invalid resource format" };
  const rawCalendarId = resource.slice(0, slash);
  const eventId = resource.slice(slash + 1);
  if (!isValidCalendarId(rawCalendarId)) return { error: "Invalid calendarId" };
  if (!isValidEventId(eventId)) return { error: "Invalid eventId" };
  return {
    calendarId: rawCalendarId === "primary" ? "primary" : rawCalendarId.toLowerCase(),
    eventId,
  };
}

function isRealCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone.trim()) return false;
  try {
    return Boolean(Intl.DateTimeFormat("en-US", { timeZone }));
  } catch {
    return false;
  }
}

function parseDateValue(value: string): number | null {
  const match = RFC3339_DATE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isRealCalendarDate(year, month, day)) return null;
  return Date.UTC(year, month - 1, day);
}

function parseDateTimeValue(value: string): number | null {
  const match = RFC3339_DATETIME.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (!isRealCalendarDate(year, month, day)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  if (match[7] !== undefined && (Number(match[8]) > 23 || Number(match[9]) > 59)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function validateTimeZoneField(
  raw: unknown,
  field: string,
): { timeZone?: string } | { error: string } {
  if (raw === undefined) return {};
  if (typeof raw !== "string" || !isValidTimeZone(raw)) {
    return { error: `Invalid ${field}.timeZone` };
  }
  return { timeZone: raw };
}

function validateDateTimePoint(
  raw: unknown,
  field: "start" | "end",
): ParsedPoint | { error: string } {
  if (!isRecord(raw)) return { error: `Missing or invalid '${field}'` };
  const hasDate = raw["date"] !== undefined;
  const hasDateTime = raw["dateTime"] !== undefined;
  if (hasDate === hasDateTime) {
    return { error: `'${field}' must specify exactly one of 'date' or 'dateTime'` };
  }
  const tz = validateTimeZoneField(raw["timeZone"], field);
  if ("error" in tz) return tz;
  if (hasDate) {
    if (typeof raw["date"] !== "string") return { error: `Invalid ${field}.date` };
    const ms = parseDateValue(raw["date"]);
    if (ms === null) return { error: `Invalid ${field}.date` };
    return { kind: "date", ms, value: { date: raw["date"], ...tz } };
  }
  if (typeof raw["dateTime"] !== "string") return { error: `Invalid ${field}.dateTime` };
  const ms = parseDateTimeValue(raw["dateTime"]);
  if (ms === null) return { error: `Invalid ${field}.dateTime` };
  return { kind: "dateTime", ms, value: { dateTime: raw["dateTime"], ...tz } };
}

function validateOptionalString(
  value: unknown,
  name: string,
  maxLength: number,
): { value?: string } | { error: string } {
  if (value === undefined) return {};
  if (typeof value !== "string" || value.length > maxLength) {
    return { error: `Invalid value for '${name}'` };
  }
  return { value };
}

function parseResponseStatus(
  raw: unknown,
): { status: CalendarAttendeeResponseStatus } | { error: string } {
  if (raw === undefined) return { status: "needsAction" };
  if (typeof raw !== "string" || !RESPONSE_STATUSES.has(raw)) {
    return { error: "Invalid attendee responseStatus" };
  }
  if (raw === "declined" || raw === "tentative" || raw === "accepted") return { status: raw };
  return { status: "needsAction" };
}

function validateAttendeeExtras(
  raw: Record<string, unknown>,
): { optional?: boolean } | { error: string } {
  const { displayName, optional, comment } = raw;
  if (displayName !== undefined && typeof displayName !== "string") {
    return { error: "Invalid attendee displayName" };
  }
  if (optional !== undefined && typeof optional !== "boolean") {
    return { error: "Invalid attendee optional flag" };
  }
  if (comment !== undefined && typeof comment !== "string") {
    return { error: "Invalid attendee comment" };
  }
  return {
    ...(optional !== undefined && { optional }),
  };
}

function validateAttendee(raw: unknown): CalendarAttendeeResponse | { error: string } {
  if (!isRecord(raw) || typeof raw["email"] !== "string") {
    return { error: "Each attendee must be an object with a valid email" };
  }
  const email = raw["email"].trim().toLowerCase();
  if (!isValidEmailAddress(email)) return { error: "Invalid attendee email" };
  const extras = validateAttendeeExtras(raw);
  if ("error" in extras) return extras;
  const status = parseResponseStatus(raw["responseStatus"]);
  if ("error" in status) return status;
  return { email, ...extras, responseStatus: status.status };
}

function validateAttendees(
  raw: unknown,
): { attendees: readonly CalendarAttendeeResponse[] } | { error: string } {
  if (raw === undefined) return { attendees: [] };
  if (!Array.isArray(raw)) return { error: "Invalid value for 'attendees'" };
  const byEmail = new Map<string, CalendarAttendeeResponse>();
  for (const item of raw) {
    const attendee = validateAttendee(item);
    if ("error" in attendee) return attendee;
    byEmail.set(attendee.email, attendee);
  }
  return { attendees: [...byEmail.values()] };
}

function validateSendUpdates(raw: unknown): string | null {
  if (raw === undefined) return null;
  if (typeof raw !== "string" || !SEND_UPDATES.has(raw)) {
    return "Invalid value for 'sendUpdates'";
  }
  return null;
}

function validateMutableStatus(
  raw: unknown,
  fallback: "confirmed" | "tentative",
): { status: "confirmed" | "tentative" } | { error: string } {
  if (raw === undefined) return { status: fallback };
  if (typeof raw !== "string" || !MUTABLE_STATUSES.has(raw)) {
    return { error: "Invalid event status" };
  }
  return { status: raw === "tentative" ? "tentative" : "confirmed" };
}

function validateOptionalEventId(
  raw: unknown,
  expectedId: string | undefined,
): { id?: string } | { error: string } {
  if (raw === undefined) return {};
  if (typeof raw !== "string" || !isValidEventId(raw)) {
    return { error: "Invalid event id" };
  }
  if (expectedId !== undefined && raw !== expectedId) {
    return { error: "Event ID in body does not match resource eventId" };
  }
  return { id: raw };
}

function validateEventTextFields(
  body: Record<string, unknown>,
): { summary?: string; description?: string; location?: string } | { error: string } {
  const summary = validateOptionalString(body["summary"], "summary", MAX_SUMMARY_LENGTH);
  if ("error" in summary) return summary;
  const description = validateOptionalString(
    body["description"],
    "description",
    MAX_DESCRIPTION_LENGTH,
  );
  if ("error" in description) return description;
  const location = validateOptionalString(body["location"], "location", MAX_LOCATION_LENGTH);
  if ("error" in location) return location;
  return {
    ...(summary.value !== undefined && { summary: summary.value }),
    ...(description.value !== undefined && { description: description.value }),
    ...(location.value !== undefined && { location: location.value }),
  };
}

function validateTimeWindow(
  rawStart: unknown,
  rawEnd: unknown,
):
  | { start: CalendarEventDateTime; end: CalendarEventDateTime }
  | { error: string; reason?: string } {
  const start = validateDateTimePoint(rawStart, "start");
  if ("error" in start) return start;
  const end = validateDateTimePoint(rawEnd, "end");
  if ("error" in end) return end;
  if (start.kind !== end.kind) {
    return {
      error: "Start and end times must either both be date or both be dateTime.",
      reason: "invalid",
    };
  }
  const empty = start.kind === "date" ? end.ms <= start.ms : end.ms < start.ms;
  if (empty) {
    return { error: "The specified time range is empty.", reason: "timeRangeEmpty" };
  }
  return { start: start.value, end: end.value };
}

export function validateEventBody(
  body: unknown,
  expectedId: string | undefined,
  defaultStatus: "confirmed" | "tentative" = "confirmed",
): ValidatedEventInput | { error: string; reason?: string } {
  if (!isRecord(body)) return { error: "Request body must be a JSON object" };
  const sendUpdatesErr = validateSendUpdates(body["sendUpdates"]);
  if (sendUpdatesErr) return { error: sendUpdatesErr };
  const id = validateOptionalEventId(body["id"], expectedId);
  if ("error" in id) return id;
  const status = validateMutableStatus(body["status"], defaultStatus);
  if ("error" in status) return status;
  const text = validateEventTextFields(body);
  if ("error" in text) return text;
  const window = validateTimeWindow(body["start"], body["end"]);
  if ("error" in window) return window;
  const attendees = validateAttendees(body["attendees"]);
  if ("error" in attendees) return attendees;
  return { ...id, ...text, status: status.status, ...window, attendees: attendees.attendees };
}

export function validateCancelBody(body: unknown): string | null {
  if (body === null || body === undefined) return null;
  if (!isRecord(body)) return "Cancel body must be null or a JSON object";
  return validateSendUpdates(body["sendUpdates"]);
}
