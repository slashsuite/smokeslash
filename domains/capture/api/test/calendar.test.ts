import { expect, it, vi } from "vitest";
import type { Target } from "@slashsuite/smokeslash-capture";
import { calendarProvider, createCalendarProvider } from "../src/index.ts";
import {
  calendarTarget,
  invalidCalendarCases,
  setupCalendarCapture as setup,
  syntheticEvents,
} from "./calendar-fixtures.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readEventId(body: unknown): string {
  if (!isRecord(body) || typeof body["id"] !== "string") {
    throw new Error("missing event id");
  }
  return body["id"];
}

function readErrorMessage(body: unknown): string {
  if (!isRecord(body) || !isRecord(body["error"]) || typeof body["error"]["message"] !== "string") {
    throw new Error("missing error message");
  }
  return body["error"]["message"];
}

it("creates a timed Calendar event, mints base32hex ID, redacts links and never calls fetch", async () => {
  using fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network forbidden"));
  const { api, sign, inspector, workspaces, request } = await setup();

  const reply = await api.accept(
    await sign("create", { ...syntheticEvents.timedWithLink, syntheticSecret: "do-not-echo" }),
  );
  expect(reply.kind).toBe("response");
  if (reply.kind !== "response") throw new Error("expected response");

  expect(reply.response.status).toBe(200);
  const id = readEventId(reply.response.body);
  expect(id).toMatch(/^[a-v0-9]{26}$/);
  expect(reply.response.body).toEqual({
    kind: "calendar#event",
    etag: `"${id}-0"`,
    id,
    status: "confirmed",
    created: "2026-12-26T18:00:00.000Z",
    updated: "2026-12-26T18:00:00.000Z",
    creator: { email: "primary@calendar.invalid", self: true },
    organizer: { email: "primary@calendar.invalid", self: true },
    start: { dateTime: "2026-12-27T10:00:00Z", timeZone: "UTC" },
    end: { dateTime: "2026-12-27T10:30:00Z", timeZone: "UTC" },
    iCalUID: `${id}@calendar.invalid`,
    sequence: 0,
    attendees: [
      { email: "alice@example.invalid", responseStatus: "needsAction" },
      { email: "bob@example.invalid", optional: true, responseStatus: "tentative" },
    ],
    eventType: "default",
  });
  const serializedReply = JSON.stringify(reply);
  expect(serializedReply).not.toContain("do-not-echo");
  expect(serializedReply).not.toContain("secret-456");
  expect(serializedReply).not.toContain("://");

  const allListed = await api.list(inspector, {});
  expect(JSON.stringify(allListed)).not.toContain("secret-456");
  expect(JSON.stringify(allListed)).not.toContain("://");

  expect(await api.list(inspector, { provider: "calendar", operation: "create" })).toMatchObject([
    {
      id: reply.captureId,
      outcome: "accepted",
      message: {
        recipients: ["alice@example.invalid", "bob@example.invalid"],
        content: [
          "Summary: Smoke sync",
          "When: 2026-12-27T10:00:00Z to 2026-12-27T10:30:00Z",
          "Location: Room 4B",
          "Description: Join [link:0] for agenda.",
        ].join("\n"),
        attachments: [],
        resource: `primary/${id}`,
      },
    },
  ]);

  const revealer = await workspaces.enter({ ...request, actor: "reveal" });
  expect(await api.reveal(revealer, reply.captureId, 0)).toBe(
    "https://example.invalid/meet?code=secret-456",
  );
  expect(fetchSpy).not.toHaveBeenCalled();
});

it("supports full lifecycle create, update, cancel with partition-local state and 404/409/410 rules", async () => {
  const provider = createCalendarProvider({ primaryEmail: "owner@example.invalid" });
  const { api, sign, inspector, create, sender, request, advance } = await setup(provider);

  const created = await api.accept(
    await sign("create", { ...syntheticEvents.allDay, id: "evt001" }),
  );
  expect(created).toMatchObject({
    kind: "response",
    response: {
      status: 200,
      body: {
        id: "evt001",
        sequence: 0,
        organizer: { email: "owner@example.invalid", self: true },
        start: { date: "2026-12-28" },
        end: { date: "2026-12-30" },
      },
    },
  });

  // Duplicate ID on same calendar is rejected with 409; same ID on another calendar succeeds.
  expect(
    await api.accept(await sign("create", { ...syntheticEvents.allDay, id: "evt001" })),
  ).toMatchObject({
    kind: "response",
    response: { status: 409, body: { error: { code: 409, status: "ALREADY_EXISTS" } } },
  });
  expect(
    await api.accept(
      await sign(
        "create",
        { ...syntheticEvents.allDay, id: "evt001" },
        {
          resource: "team@example.invalid",
        },
      ),
    ),
  ).toMatchObject({
    kind: "response",
    response: {
      status: 200,
      body: { id: "evt001", organizer: { email: "team@example.invalid", self: true } },
    },
  });

  // Update increments sequence, preserves created/iCalUID, and updates recipients/content.
  advance(5_000);
  const updated = await api.accept(
    await sign("update", { ...syntheticEvents.updatedTimed, id: "evt001" }, { resource: "evt001" }),
  );
  expect(updated).toMatchObject({
    kind: "response",
    response: {
      status: 200,
      body: {
        id: "evt001",
        etag: '"evt001-1"',
        sequence: 1,
        status: "tentative",
        created: "2026-12-26T18:00:00.000Z",
        updated: "2026-12-26T18:00:05.000Z",
        iCalUID: "evt001@calendar.invalid",
      },
    },
  });

  // Cross-run isolation: another run cannot update or cancel evt001.
  const otherRun: Target = {
    ...calendarTarget,
    scope: { kind: "smoke", workspaceId: "box", runId: "other-run" },
  };
  create(otherRun);
  const otherSource = await sender.enter({ ...request, ...otherRun });
  expect(
    await api.accept(
      await sign("update", syntheticEvents.allDay, { resource: "evt001", context: otherSource }),
    ),
  ).toMatchObject({
    kind: "response",
    response: { status: 404, body: { error: { code: 404, status: "NOT_FOUND" } } },
  });
  expect(
    await api.accept(await sign("cancel", null, { resource: "evt001", context: otherSource })),
  ).toMatchObject({
    kind: "response",
    response: { status: 404, body: { error: { code: 404, status: "NOT_FOUND" } } },
  });

  // Cancel returns 204 and records previous attendees; subsequent cancel/update return 410, re-create 409.
  const cancelled = await api.accept(
    await sign("cancel", { sendUpdates: "none" }, { resource: "primary/evt001" }),
  );
  expect(cancelled).toMatchObject({
    kind: "response",
    response: { status: 204, body: null },
  });
  expect(await api.list(inspector, { provider: "calendar", operation: "cancel" })).toMatchObject([
    {
      outcome: "accepted",
      message: {
        recipients: ["carol@example.invalid"],
        content: "Cancelled: Smoke sync (rescheduled)",
        resource: "primary/evt001",
      },
    },
  ]);

  expect(await api.accept(await sign("cancel", null, { resource: "evt001" }))).toMatchObject({
    kind: "response",
    response: { status: 410, body: { error: { code: 410, status: "FAILED_PRECONDITION" } } },
  });
  expect(
    await api.accept(await sign("update", syntheticEvents.allDay, { resource: "evt001" })),
  ).toMatchObject({
    kind: "response",
    response: { status: 410, body: { error: { code: 410, status: "FAILED_PRECONDITION" } } },
  });
  expect(
    await api.accept(await sign("create", { ...syntheticEvents.allDay, id: "evt001" })),
  ).toMatchObject({
    kind: "response",
    response: { status: 409, body: { error: { code: 409, status: "ALREADY_EXISTS" } } },
  });
});

it.each(invalidCalendarCases)(
  "rejects $label with Calendar 400 INVALID_ARGUMENT",
  async ({ op, body, resource, pattern }) => {
    const { api, sign } = await setup();
    const reply = await api.accept(await sign(op, body, resource ? { resource } : {}));
    expect(reply).toMatchObject({
      kind: "response",
      response: {
        status: 400,
        body: { error: { code: 400, status: "INVALID_ARGUMENT" } },
      },
    });
    if (reply.kind !== "response") throw new Error("expected response");
    expect(readErrorMessage(reply.response.body)).toMatch(pattern);
  },
);

it("rejects mismatched body.id on update, bad options and unsupported operations", async () => {
  expect(() => createCalendarProvider({ primaryEmail: "bad" })).toThrow(/invalid primaryEmail/);
  expect(calendarProvider.handle("patch", { body: {} }, [], 1)).toMatchObject({
    accepted: false,
    response: { status: 400, body: { error: { message: "Unsupported operation" } } },
  });
  const { api, sign } = await setup();
  await api.accept(await sign("create", { ...syntheticEvents.allDay, id: "evt100" }));
  expect(
    await api.accept(
      await sign("update", { ...syntheticEvents.allDay, id: "evt200" }, { resource: "evt100" }),
    ),
  ).toMatchObject({
    kind: "response",
    response: { status: 400, body: { error: { message: /does not match/ } } },
  });
});

it("supports idempotent retries, conflict refusal, injected 503 refusal and timeout recovery", async () => {
  const { api, sign, inspector } = await setup();
  const route = { provider: "calendar", operation: "create" };

  await api.inject(inspector, { ...route, kind: "refuse" });
  expect(
    await api.accept(
      await sign("create", { ...syntheticEvents.allDay, id: "evt777" }, { idempotencyKey: "c1" }),
    ),
  ).toMatchObject({
    response: {
      status: 503,
      body: { error: { code: 503, status: "UNAVAILABLE", message: "Backend Error" } },
    },
  });

  await api.inject(inspector, { ...route, kind: "timeout" });
  expect(
    await api.accept(
      await sign("create", { ...syntheticEvents.allDay, id: "evt777" }, { idempotencyKey: "c1" }),
    ),
  ).toMatchObject({ kind: "timeout" });

  // Timeout capture still committed state in partition history, and idempotent retry recovers 200.
  const recovered = await api.accept(
    await sign("create", { ...syntheticEvents.allDay, id: "evt777" }, { idempotencyKey: "c1" }),
  );
  expect(recovered).toMatchObject({ kind: "response", response: { status: 200 } });
  expect(
    await api.accept(await sign("create", syntheticEvents.timedWithLink, { idempotencyKey: "c1" })),
  ).toMatchObject({ kind: "response", response: { status: 409 } });
  expect(await api.accept(await sign("cancel", null, { resource: "evt777" }))).toMatchObject({
    kind: "response",
    response: { status: 204, body: null },
  });
});
