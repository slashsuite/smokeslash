import { MemoryStore, service, type Context } from "@slashsuite/smokeslash-workspaces";
import {
  captureService,
  encodeRequest,
  MemoryCaptureStore,
  type Provider,
  type Target,
} from "@slashsuite/smokeslash-capture";
import { calendarProvider } from "../src/index.ts";

export const calendarTarget: Target = {
  application: "app",
  tenant: "one",
  scope: { kind: "smoke", workspaceId: "box", runId: "run" },
};

export async function setupCalendarCapture(
  provider: Provider = calendarProvider,
  startTime = Date.UTC(2026, 11, 26, 18, 0, 0),
) {
  let currentTime = startTime;
  const now = () => currentTime;
  const advance = (ms: number) => {
    currentTime += ms;
  };
  const spaces = new MemoryStore(now);
  const store = new MemoryCaptureStore(spaces, now);
  const key = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
  const options = {
    now,
    store: spaces,
    replay: spaces,
    keys: { key: () => key },
    identity: {
      authorize: ({ actor }: { actor: string }) =>
        actor === "admin" ? ["inspect", "reveal"] : [actor],
    },
  };
  const workspaces = service({
    ...options,
    application: calendarTarget.application,
    name: "capture",
  });
  const sender = service({ ...options, application: calendarTarget.application, name: "sender" });
  const api = captureService({
    workspaces,
    now,
    store,
    providers: [provider],
    issuers: ["sender"],
    inspectors: ["inspect"],
    revealers: ["reveal"],
    retentionMs: 60_000,
  });
  function create(t: Target) {
    spaces.create(t, t.scope.kind === "smoke" ? now() + 200_000 : undefined);
    for (const actor of ["admin", "inspect", "reveal"]) spaces.membership(t, actor, true);
  }
  create(calendarTarget);
  const request = {
    ...calendarTarget,
    sessionId: "session",
    requestId: "request",
    actor: "admin",
  };
  const inspector = await workspaces.enter(request);
  const source = await sender.enter(request);
  async function sign(
    operation: "create" | "update" | "cancel",
    body: unknown,
    opts: { idempotencyKey?: string; resource?: string; context?: Context } = {},
  ) {
    const payload = encodeRequest({
      body,
      ...(opts.idempotencyKey !== undefined && { idempotencyKey: opts.idempotencyKey }),
      ...(opts.resource !== undefined && { resource: opts.resource }),
    });
    const envelope = await sender.send(opts.context ?? source, {
      audience: "capture",
      operation: `calendar.${operation}`,
      payload,
      keyId: "key",
      messageId: crypto.randomUUID(),
    });
    return { provider: "calendar", operation, issuer: "sender", payload, envelope };
  }
  return { api, sign, inspector, sender, workspaces, request, create, advance };
}

export const syntheticEvents = {
  timedWithLink: {
    summary: "Smoke sync",
    description: "Join https://example.invalid/meet?code=secret-456 for agenda.",
    location: "Room 4B",
    start: { dateTime: "2026-12-27T10:00:00Z", timeZone: "UTC" },
    end: { dateTime: "2026-12-27T10:30:00Z", timeZone: "UTC" },
    attendees: [
      { email: "Alice@example.invalid", displayName: "Alice" },
      { email: "bob@example.invalid", optional: true, responseStatus: "tentative" },
      { email: "alice@example.invalid", displayName: "Alice Duplicate" },
    ],
    sendUpdates: "all",
  },
  allDay: {
    summary: "Team offsite",
    start: { date: "2026-12-28" },
    end: { date: "2026-12-30" },
  },
  updatedTimed: {
    summary: "Smoke sync (rescheduled)",
    location: "https://example.invalid/room-2",
    start: { dateTime: "2026-12-27T11:00:00+02:00", timeZone: "Africa/Johannesburg" },
    end: { dateTime: "2026-12-27T12:00:00+02:00", timeZone: "Africa/Johannesburg" },
    status: "tentative",
    attendees: [{ email: "carol@example.invalid", responseStatus: "accepted" }],
  },
};

export type InvalidCalendarCase = Readonly<{
  label: string;
  op: "create" | "update" | "cancel";
  body: unknown;
  resource?: string;
  pattern: RegExp;
}>;

export const invalidCalendarCases: readonly InvalidCalendarCase[] = [
  { label: "non-object create body", op: "create", body: null, pattern: /JSON object/ },
  {
    label: "invalid calendarId",
    op: "create",
    body: syntheticEvents.allDay,
    resource: "not-an-email",
    pattern: /Invalid calendarId/,
  },
  {
    label: "missing start",
    op: "create",
    body: { end: { date: "2026-12-28" } },
    pattern: /'start'/,
  },
  { label: "missing end", op: "create", body: { start: { date: "2026-12-28" } }, pattern: /'end'/ },
  {
    label: "both date and dateTime",
    op: "create",
    body: {
      start: { date: "2026-12-28", dateTime: "2026-12-28T10:00:00Z" },
      end: { date: "2026-12-29" },
    },
    pattern: /exactly one/,
  },
  {
    label: "mixed date and dateTime",
    op: "create",
    body: { start: { date: "2026-12-28" }, end: { dateTime: "2026-12-29T10:00:00Z" } },
    pattern: /both be date/,
  },
  {
    label: "non-existent calendar date",
    op: "create",
    body: { start: { date: "2026-02-30" }, end: { date: "2026-03-01" } },
    pattern: /Invalid start\.date/,
  },
  {
    label: "dateTime missing timezone offset",
    op: "create",
    body: { start: { dateTime: "2026-12-27T10:00:00" }, end: { dateTime: "2026-12-27T11:00:00Z" } },
    pattern: /Invalid start\.dateTime/,
  },
  {
    label: "invalid timeZone",
    op: "create",
    body: {
      start: { dateTime: "2026-12-27T10:00:00Z", timeZone: "Mars/Olympus" },
      end: { dateTime: "2026-12-27T11:00:00Z" },
    },
    pattern: /timeZone/,
  },
  {
    label: "end before start timed",
    op: "create",
    body: {
      start: { dateTime: "2026-12-27T11:00:00Z" },
      end: { dateTime: "2026-12-27T10:00:00Z" },
    },
    pattern: /time range is empty/,
  },
  {
    label: "equal all-day dates",
    op: "create",
    body: { start: { date: "2026-12-28" }, end: { date: "2026-12-28" } },
    pattern: /time range is empty/,
  },
  {
    label: "invalid event id characters",
    op: "create",
    body: { ...syntheticEvents.allDay, id: "BAD_ID!" },
    pattern: /Invalid event id/,
  },
  {
    label: "invalid attendee email",
    op: "create",
    body: { ...syntheticEvents.allDay, attendees: [{ email: "not-an-email" }] },
    pattern: /Invalid attendee email/,
  },
  {
    label: "invalid attendee responseStatus",
    op: "create",
    body: {
      ...syntheticEvents.allDay,
      attendees: [{ email: "ok@example.invalid", responseStatus: "maybe" }],
    },
    pattern: /responseStatus/,
  },
  {
    label: "cancelled status on create",
    op: "create",
    body: { ...syntheticEvents.allDay, status: "cancelled" },
    pattern: /Invalid event status/,
  },
  {
    label: "invalid sendUpdates",
    op: "create",
    body: { ...syntheticEvents.allDay, sendUpdates: "everyone" },
    pattern: /sendUpdates/,
  },
  {
    label: "missing resource on update",
    op: "update",
    body: syntheticEvents.allDay,
    pattern: /Missing eventId/,
  },
  {
    label: "invalid eventId on cancel",
    op: "cancel",
    body: null,
    resource: "bad!",
    pattern: /Invalid eventId/,
  },
  {
    label: "non-object cancel body",
    op: "cancel",
    body: "nope",
    resource: "evt001",
    pattern: /Cancel body/,
  },
];
