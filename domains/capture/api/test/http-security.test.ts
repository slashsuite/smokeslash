import { afterEach, describe, expect, it, vi } from "vitest";
import type { Target } from "@slashsuite/smokeslash-capture";
import { syntheticEmails } from "./fixtures.ts";
import { syntheticEvents } from "./calendar-fixtures.ts";
import {
  COMBINED_TOKEN,
  defaultTarget,
  expectRecord,
  expectString,
  jsonReq,
  setupHttpCapture,
} from "./http-fixtures.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("capture HTTP fake: isolation and redaction", () => {
  it("returns a generic provider error when the capture store fails", async () => {
    const { fake, store } = await setupHttpCapture();
    vi.spyOn(store, "transact").mockRejectedValueOnce(new Error("private store detail"));
    const response = await fake.handle(
      jsonReq("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
        body: syntheticEvents.allDay,
      }),
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      error: { code: 500, status: "INTERNAL", message: "Capture storage failed" },
    });
  });

  it("forwards provider 404, 409, and 410 responses and rejects live or expired contexts", async () => {
    const { fake, enterFor, makeFake, advance } = await setupHttpCapture();

    expect(
      (
        await fake.handle(
          jsonReq("https://www.googleapis.com/calendar/v3/calendars/primary/events/missing01", {
            method: "PUT",
            body: syntheticEvents.allDay,
          }),
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await fake.handle(
          jsonReq("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
            body: { ...syntheticEvents.allDay, id: "evtid00001" },
          }),
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await fake.handle(
          jsonReq("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
            body: { ...syntheticEvents.allDay, id: "evtid00001" },
          }),
        )
      ).status,
    ).toBe(409);

    expect(
      (
        await fake.handle(
          jsonReq("https://www.googleapis.com/calendar/v3/calendars/primary/events/evtid00001", {
            method: "DELETE",
          }),
        )
      ).status,
    ).toBe(204);

    expect(
      (
        await fake.handle(
          jsonReq("https://www.googleapis.com/calendar/v3/calendars/primary/events/evtid00001", {
            method: "DELETE",
          }),
        )
      ).status,
    ).toBe(410);

    const live = await enterFor({
      application: "app",
      tenant: "tenant-a",
      scope: { kind: "live" },
    });
    const liveFake = makeFake(live.source);
    expect(
      (
        await liveFake.handle(
          jsonReq("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
            body: { raw: syntheticEmails.plainWithLink() },
          }),
        )
      ).status,
    ).toBe(403);

    advance(400_000);
    expect(
      (
        await fake.handle(
          jsonReq("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
            body: { raw: syntheticEmails.plainWithLink() },
          }),
        )
      ).status,
    ).toBe(403);
  });

  it("ignores caller-supplied tenant or workspace headers/query and isolates partitions", async () => {
    const { api, createWorkspace, enterFor, makeFake, fake, inspector } = await setupHttpCapture();

    const otherTarget: Target = {
      application: "app",
      tenant: "tenant-b",
      scope: { kind: "smoke", workspaceId: "ws-b", runId: "run-b" },
    };
    createWorkspace(otherTarget);
    const other = await enterFor(otherTarget);
    const otherFake = makeFake(other.source);

    const gmailRes = await fake.handle(
      jsonReq(
        "https://gmail.googleapis.com/gmail/v1/users/me/messages/send?tenant=tenant-b&workspaceId=ws-b&runId=run-b",
        {
          headers: {
            "x-tenant-id": "tenant-b",
            "x-workspace-id": "ws-b",
            "x-run-id": "run-b",
            "x-smokeslash-tenant": "tenant-b",
          },
          body: { raw: syntheticEmails.plainWithLink() },
        },
      ),
    );
    expect(gmailRes.status).toBe(200);
    const threadId = expectString(expectRecord(await gmailRes.json())["threadId"]);

    const calRes = await fake.handle(
      jsonReq("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
        body: { ...syntheticEvents.allDay, id: "isolated01" },
      }),
    );
    expect(calRes.status).toBe(200);

    expect(await api.list(inspector)).toHaveLength(2);
    expect(await api.list(other.inspector)).toHaveLength(0);

    expect(
      (
        await otherFake.handle(
          jsonReq("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
            body: { raw: syntheticEmails.plainWithLink(), threadId },
          }),
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await otherFake.handle(
          jsonReq("https://www.googleapis.com/calendar/v3/calendars/primary/events/isolated01", {
            method: "DELETE",
          }),
        )
      ).status,
    ).toBe(404);
  });

  it("redacts private URLs from HTTP responses and inspector lists while gating reveal", async () => {
    const { fake, api, enterFor } = await setupHttpCapture();
    const inspectOnly = await enterFor(defaultTarget, "inspect");
    const revealOnly = await enterFor(defaultTarget, "reveal");

    const gmailText = await (
      await fake.handle(
        jsonReq("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
          body: { raw: syntheticEmails.plainWithLink() },
        }),
      )
    ).text();
    expect(gmailText).not.toContain("secret-123");
    expect(gmailText).not.toContain(COMBINED_TOKEN);

    const calText = await (
      await fake.handle(
        jsonReq("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
          body: syntheticEvents.timedWithLink,
        }),
      )
    ).text();
    expect(calText).not.toContain("secret-456");
    expect(calText).not.toContain("Smoke sync");
    expect(calText).not.toContain(COMBINED_TOKEN);

    const listed = await api.list(inspectOnly.inspector);
    expect(listed).toHaveLength(2);
    for (const capture of listed) {
      const serialized = JSON.stringify(capture);
      expect(serialized).not.toContain("secret-123");
      expect(serialized).not.toContain("secret-456");
      expect(serialized).not.toContain(COMBINED_TOKEN);
    }

    const gmailId = listed[0]?.id ?? "";
    const calId = listed[1]?.id ?? "";
    await expect(api.reveal(inspectOnly.inspector, gmailId, 0)).rejects.toThrow(/access denied/);
    expect(await api.reveal(revealOnly.inspector, gmailId, 0)).toBe(
      "https://example.invalid/invite?token=secret-123",
    );
    expect(await api.reveal(revealOnly.inspector, calId, 0)).toBe(
      "https://example.invalid/meet?code=secret-456",
    );
  });
});
