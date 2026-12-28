import { describe, expect, it } from "vitest";
import { isSyntheticToken } from "../src/http-auth.ts";
import { SYNTHETIC_TOKEN_PREFIX } from "../src/http-types.ts";
import { syntheticEmails } from "./fixtures.ts";
import { syntheticEvents } from "./calendar-fixtures.ts";
import {
  CALENDAR_TOKEN,
  expectRecord,
  expectString,
  GMAIL_TOKEN,
  jsonReq,
  setupHttpCapture,
} from "./http-fixtures.ts";

describe("capture HTTP fake: Gmail and Calendar valid responses", () => {
  it("handles Gmail users.messages.send for me, email userId, and threaded reply", async () => {
    const { fake, api, inspector } = await setupHttpCapture();

    const firstRes = await fake.handle(
      jsonReq("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        token: GMAIL_TOKEN,
        body: { raw: syntheticEmails.plainWithLink() },
      }),
    );
    expect(firstRes.status).toBe(200);
    expect(firstRes.headers.get("content-type")).toContain("application/json");
    expect(firstRes.headers.get("cache-control")).toBe("no-store");
    const firstBody = expectRecord(await firstRes.json());
    expect(expectString(firstBody["id"])).toMatch(/^[0-9a-f]{16}$/);
    expect(firstBody["labelIds"]).toEqual(["SENT"]);
    const threadId = expectString(firstBody["threadId"]);

    const replyRes = await fake.handle(
      jsonReq("https://gmail.googleapis.com/gmail/v1/users/alice%40example.invalid/messages/send", {
        token: GMAIL_TOKEN,
        body: {
          raw: syntheticEmails.multipartMixedWithAttachment("col1,col2\n1,2\n"),
          threadId,
        },
      }),
    );
    expect(replyRes.status).toBe(200);
    const replyBody = expectRecord(await replyRes.json());
    expect(replyBody["threadId"]).toBe(threadId);
    expect(replyBody["id"]).not.toBe(threadId);

    const entries = await api.list(inspector, { provider: "gmail", operation: "send" });
    expect(entries).toHaveLength(2);
    expect(entries[1]?.message?.attachments).toHaveLength(1);
    expect(entries[1]?.message?.attachments[0]?.name).toBe("metrics.csv");
  });

  it("handles Calendar events.insert, events.update, and events.delete with query sendUpdates", async () => {
    const { fake, api, inspector, advance } = await setupHttpCapture();

    const createRes = await fake.handle(
      jsonReq(
        "https://www.googleapis.com/calendar/v3/calendars/team%40example.invalid/events?sendUpdates=all",
        {
          token: CALENDAR_TOKEN,
          body: {
            start: syntheticEvents.timedWithLink.start,
            end: syntheticEvents.timedWithLink.end,
            summary: syntheticEvents.timedWithLink.summary,
            description: syntheticEvents.timedWithLink.description,
            attendees: syntheticEvents.timedWithLink.attendees,
          },
        },
      ),
    );
    expect(createRes.status).toBe(200);
    const created = expectRecord(await createRes.json());
    const eventId = expectString(created["id"]);
    expect(created["kind"]).toBe("calendar#event");
    expect(created["sequence"]).toBe(0);
    expect(expectRecord(created["organizer"])["email"]).toBe("team@example.invalid");

    advance(10_000);
    const updateRes = await fake.handle(
      jsonReq(
        `https://www.googleapis.com/calendar/v3/calendars/team%40example.invalid/events/${eventId}?sendUpdates=none`,
        {
          method: "PUT",
          token: CALENDAR_TOKEN,
          body: syntheticEvents.updatedTimed,
        },
      ),
    );
    expect(updateRes.status).toBe(200);
    const updated = expectRecord(await updateRes.json());
    expect(updated["id"]).toBe(eventId);
    expect(updated["sequence"]).toBe(1);
    expect(updated["status"]).toBe("tentative");

    const deleteRes = await fake.handle(
      jsonReq(
        `https://www.googleapis.com/calendar/v3/calendars/team%40example.invalid/events/${eventId}?sendUpdates=externalOnly`,
        {
          method: "DELETE",
          token: CALENDAR_TOKEN,
        },
      ),
    );
    expect(deleteRes.status).toBe(204);
    expect(await deleteRes.text()).toBe("");

    const entries = await api.list(inspector, { provider: "calendar" });
    expect(entries.map((entry) => entry.operation)).toEqual(["create", "update", "cancel"]);
  });

  it("supports Idempotency-Key replay after injected timeout, key conflict 409, and injected refuse 503", async () => {
    const { fake, api, inspector } = await setupHttpCapture();

    await api.inject(inspector, { provider: "gmail", operation: "send", kind: "timeout" });
    const reqInit = {
      token: GMAIL_TOKEN,
      headers: { "idempotency-key": "idem-gmail-001" },
      body: { raw: syntheticEmails.plainWithLink() },
    };

    const timedOut = await fake.handle(
      jsonReq("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", reqInit),
    );
    expect(timedOut.status).toBe(504);

    const replayed = await fake.handle(
      jsonReq("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", reqInit),
    );
    expect(replayed.status).toBe(200);
    const replayedId = expectString(expectRecord(await replayed.json())["id"]);

    const conflict = await fake.handle(
      jsonReq("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        token: GMAIL_TOKEN,
        headers: { "idempotency-key": "idem-gmail-001" },
        body: { raw: syntheticEmails.htmlOnly() },
      }),
    );
    expect(conflict.status).toBe(409);

    await api.inject(inspector, { provider: "calendar", operation: "create", kind: "refuse" });
    const refused = await fake.handle(
      jsonReq("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
        token: CALENDAR_TOKEN,
        body: syntheticEvents.allDay,
      }),
    );
    expect(refused.status).toBe(503);

    const gmailEntries = await api.list(inspector, {
      provider: "gmail",
      idempotencyKey: "idem-gmail-001",
    });
    expect(gmailEntries.map((entry) => entry.outcome)).toEqual(["timeout", "duplicate", "refused"]);
    expect(expectRecord(gmailEntries[0]?.response.body)["id"]).toBe(replayedId);
  });
});

describe("capture HTTP fake: credentials and failure paths", () => {
  it("rejects non-synthetic or real-looking tokens at configuration time", async () => {
    const { makeFake, source } = await setupHttpCapture();

    expect(isSyntheticToken(GMAIL_TOKEN)).toBe(true);
    expect(isSyntheticToken("ya29.a0AfH6SMB_real_google_token")).toBe(false);

    const badTokens = [
      "",
      "ya29.a0AfH6SMB_real_google_token",
      "1//0e-real-refresh-token",
      "AIzaSyRealApiKeyValue12345",
      "EAAJRealMetaGraphToken12345",
      "eyJhbGciOiJIUzI1NiJ9.payload.sig",
      "plain-secret-token",
      `${SYNTHETIC_TOKEN_PREFIX}ab`,
      `${SYNTHETIC_TOKEN_PREFIX}has space`,
    ];
    for (const token of badTokens) {
      expect(() => makeFake(source, { credentials: [{ token, providers: ["gmail"] }] })).toThrow(
        /synthetic token/,
      );
    }
    expect(() => makeFake(source, { credentials: [] })).toThrow(/at least one synthetic/);
  });

  it("enforces Bearer auth 401 and provider scoping 403 without echoing presented secrets", async () => {
    const { fake } = await setupHttpCapture();
    const leakedProbe = "ya29.secret_probe_must_not_echo";

    const noAuth = await fake.handle(
      jsonReq("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        token: null,
        body: { raw: syntheticEmails.plainWithLink() },
      }),
    );
    expect(noAuth.status).toBe(401);
    expect(noAuth.headers.get("www-authenticate")).toContain("Bearer");

    const badToken = await fake.handle(
      jsonReq("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        token: leakedProbe,
        body: { raw: syntheticEmails.plainWithLink() },
      }),
    );
    expect(badToken.status).toBe(401);
    expect(await badToken.text()).not.toContain(leakedProbe);

    const wrongProvider = await fake.handle(
      jsonReq("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        token: CALENDAR_TOKEN,
        body: { raw: syntheticEmails.plainWithLink() },
      }),
    );
    expect(wrongProvider.status).toBe(403);
    expect(await wrongProvider.text()).not.toContain(CALENDAR_TOKEN);
  });

  it("rejects unknown routes, disallowed methods, bad path segments, bad media types, and oversized bodies", async () => {
    const { makeFake, source } = await setupHttpCapture();
    const smallFake = makeFake(source, { maxRequestBytes: 256 });

    expect(
      (
        await smallFake.handle(
          jsonReq("https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send", {
            body: { raw: syntheticEmails.plainWithLink() },
          }),
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await smallFake.handle(
          jsonReq("https://gmail.googleapis.com/gmail/v1/users/me/messages/send?uploadType=media", {
            body: { raw: syntheticEmails.plainWithLink() },
          }),
        )
      ).status,
    ).toBe(400);

    const wrongGmailMethod = await smallFake.handle(
      jsonReq("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", { method: "GET" }),
    );
    expect(wrongGmailMethod.status).toBe(405);
    expect(wrongGmailMethod.headers.get("allow")).toBe("POST");

    const patchCalendar = await smallFake.handle(
      jsonReq("https://www.googleapis.com/calendar/v3/calendars/primary/events/evt001", {
        method: "PATCH",
        body: syntheticEvents.allDay,
      }),
    );
    expect(patchCalendar.status).toBe(405);
    expect(patchCalendar.headers.get("allow")).toBe("PUT, DELETE");

    expect(
      (
        await smallFake.handle(
          jsonReq("https://www.googleapis.com/calendar/v3/calendars/primary%2Fother/events", {
            body: syntheticEvents.allDay,
          }),
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await smallFake.handle(
          jsonReq("https://gmail.googleapis.com/gmail/v1/users/%ZZ/messages/send", {
            body: { raw: "abc" },
          }),
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await smallFake.handle(
          jsonReq("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
            headers: { "content-type": "text/plain" },
            body: "raw text",
          }),
        )
      ).status,
    ).toBe(415);

    expect(
      (
        await smallFake.handle(
          jsonReq("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
            body: "{not-json",
          }),
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await smallFake.handle(
          jsonReq("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
            body: { ...syntheticEvents.allDay, description: "x".repeat(400) },
          }),
        )
      ).status,
    ).toBe(413);

    expect(
      (
        await smallFake.handle(
          jsonReq(
            "https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=all",
            {
              body: { ...syntheticEvents.allDay, sendUpdates: "none" },
            },
          ),
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await smallFake.handle(
          jsonReq("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
            headers: { "idempotency-key": "bad key with spaces" },
            body: syntheticEvents.allDay,
          }),
        )
      ).status,
    ).toBe(400);
  });
});
