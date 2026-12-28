import { expect, it } from "vitest";
import { setupCalendarCapture as setup, syntheticEvents } from "./calendar-fixtures.ts";

it("redacts syntheticEvents.timedWithLink across serialized reply, inspector listing and replay", async () => {
  const { api, sign, inspector, workspaces, request } = await setup();

  const reply = await api.accept(
    await sign("create", syntheticEvents.timedWithLink, { idempotencyKey: "timed-link-1" }),
  );
  expect(reply.kind).toBe("response");

  const replay = await api.accept(
    await sign("create", syntheticEvents.timedWithLink, { idempotencyKey: "timed-link-1" }),
  );
  expect(replay.kind).toBe("response");

  const listed = await api.list(inspector, {});
  for (const serialized of [
    JSON.stringify(reply),
    JSON.stringify(replay),
    JSON.stringify(listed),
  ]) {
    expect(serialized).not.toContain("secret-456");
    expect(serialized).not.toContain("://");
  }

  const revealer = await workspaces.enter({ ...request, actor: "reveal" });
  expect(await api.reveal(revealer, reply.captureId, 0)).toBe(
    "https://example.invalid/meet?code=secret-456",
  );
});

it("never leaks private links from user-controlled fields in replies, listings or replay on create/update/cancel", async () => {
  const { api, sign, inspector, workspaces, request, advance } = await setup();

  const createSecrets = [
    "secret-create-summary",
    "secret-create-location",
    "secret-create-description",
    "secret-create-display",
    "secret-create-comment",
  ];
  const createBody = {
    id: "evtpriv1",
    summary: `Review https://example.invalid/s?t=${createSecrets[0]}`,
    location: `https://example.invalid/l?t=${createSecrets[1]}`,
    description: `Agenda https://example.invalid/d?t=${createSecrets[2]}`,
    start: { dateTime: "2026-12-27T10:00:00Z", timeZone: "UTC" },
    end: { dateTime: "2026-12-27T10:30:00Z", timeZone: "UTC" },
    attendees: [
      {
        email: "alice@example.invalid",
        displayName: `Alice https://example.invalid/n?t=${createSecrets[3]}`,
        comment: `Note https://example.invalid/c?t=${createSecrets[4]}`,
        responseStatus: "accepted",
      },
    ],
  };

  // Timeout then idempotent replay on create.
  await api.inject(inspector, { provider: "calendar", operation: "create", kind: "timeout" });
  const timedOut = await api.accept(
    await sign("create", createBody, { idempotencyKey: "priv-c1" }),
  );
  expect(timedOut.kind).toBe("timeout");
  const createReplay = await api.accept(
    await sign("create", createBody, { idempotencyKey: "priv-c1" }),
  );
  expect(createReplay.kind).toBe("response");

  // Update with private links in every user-controlled field, then idempotent replay.
  advance(5_000);
  const updateSecrets = [
    "secret-update-summary",
    "secret-update-location",
    "secret-update-description",
    "secret-update-display",
    "secret-update-comment",
  ];
  const updateBody = {
    id: "evtpriv1",
    summary: `Updated https://example.invalid/us?t=${updateSecrets[0]}`,
    location: `https://example.invalid/ul?t=${updateSecrets[1]}`,
    description: `Notes https://example.invalid/ud?t=${updateSecrets[2]}`,
    start: { dateTime: "2026-12-27T11:00:00Z", timeZone: "UTC" },
    end: { dateTime: "2026-12-27T11:30:00Z", timeZone: "UTC" },
    attendees: [
      {
        email: "carol@example.invalid",
        displayName: `Carol https://example.invalid/un?t=${updateSecrets[3]}`,
        comment: `Comment https://example.invalid/uc?t=${updateSecrets[4]}`,
        optional: true,
        responseStatus: "tentative",
      },
    ],
  };
  const updateReply = await api.accept(
    await sign("update", updateBody, { resource: "evtpriv1", idempotencyKey: "priv-u1" }),
  );
  expect(updateReply.kind).toBe("response");
  const updateReplay = await api.accept(
    await sign("update", updateBody, { resource: "evtpriv1", idempotencyKey: "priv-u1" }),
  );
  expect(updateReplay.kind).toBe("response");

  // Cancel preserves redacted summary and updated recipients without leaking links.
  const cancelReply = await api.accept(await sign("cancel", null, { resource: "evtpriv1" }));
  expect(cancelReply).toMatchObject({ kind: "response", response: { status: 204, body: null } });

  const allListed = await api.list(inspector, {});
  const surfaces = [
    JSON.stringify(timedOut),
    JSON.stringify(createReplay),
    JSON.stringify(updateReply),
    JSON.stringify(updateReplay),
    JSON.stringify(cancelReply),
    JSON.stringify(allListed),
  ];
  for (const serialized of surfaces) {
    expect(serialized).not.toContain("://");
    for (const secret of [...createSecrets, ...updateSecrets]) {
      expect(serialized).not.toContain(secret);
    }
  }

  expect(allListed.at(-1)).toMatchObject({
    operation: "cancel",
    outcome: "accepted",
    message: {
      recipients: ["carol@example.invalid"],
      content: "Cancelled: Updated [link:0]",
      resource: "primary/evtpriv1",
    },
  });

  // Authorized revealer can still recover original message links from create and update.
  const revealer = await workspaces.enter({ ...request, actor: "reveal" });
  expect(await api.reveal(revealer, timedOut.captureId, 0)).toBe(
    `https://example.invalid/s?t=${createSecrets[0]}`,
  );
  expect(await api.reveal(revealer, timedOut.captureId, 1)).toBe(
    `https://example.invalid/l?t=${createSecrets[1]}`,
  );
  expect(await api.reveal(revealer, timedOut.captureId, 2)).toBe(
    `https://example.invalid/d?t=${createSecrets[2]}`,
  );
  expect(await api.reveal(revealer, updateReply.captureId, 0)).toBe(
    `https://example.invalid/us?t=${updateSecrets[0]}`,
  );
  expect(await api.reveal(revealer, updateReply.captureId, 1)).toBe(
    `https://example.invalid/ul?t=${updateSecrets[1]}`,
  );
  expect(await api.reveal(revealer, updateReply.captureId, 2)).toBe(
    `https://example.invalid/ud?t=${updateSecrets[2]}`,
  );
});

it("falls back to Cancelled event id when summary is omitted on update before cancel", async () => {
  const { api, sign, inspector } = await setup();

  await api.accept(await sign("create", { ...syntheticEvents.allDay, id: "evtnosum1" }));
  await api.accept(
    await sign(
      "update",
      { start: { date: "2026-12-28" }, end: { date: "2026-12-29" } },
      { resource: "evtnosum1" },
    ),
  );
  expect(await api.accept(await sign("cancel", null, { resource: "evtnosum1" }))).toMatchObject({
    kind: "response",
    response: { status: 204, body: null },
  });
  expect(await api.list(inspector, { provider: "calendar", operation: "cancel" })).toMatchObject([
    {
      outcome: "accepted",
      message: {
        recipients: [],
        content: "Cancelled event evtnosum1",
        resource: "primary/evtnosum1",
      },
    },
  ]);
});
