import { renderToString } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { CaptureViewer } from "../src";
import { listing } from "../src/inspection";

test("the server renders only the pending state without starting a session", () => {
  const post = vi.fn<() => Promise<Response>>();
  const html = renderToString(<CaptureViewer post={post} />);
  expect(html).toContain("Checking access");
  expect(post).not.toHaveBeenCalled();
});

test("the viewer rejects unexpected host fields, link text and invalid times", () => {
  const data = { workspace: "Dock", version: crypto.randomUUID(), remainingMs: 5000 };
  const row = {
    id: crypto.randomUUID(),
    provider: "mail",
    operation: "send",
    at: 1,
    attempt: 1,
    outcome: "accepted",
    recipients: 1,
    attachments: 0,
    markers: [0],
  };
  for (const change of [
    { response: {} },
    { markers: ["https://private.invalid"] },
    { at: 1e18 },
    { provider: "www.private.invalid" },
    { outcome: "private" },
  ]) {
    expect(listing.safeParse({ ...data, records: [{ ...row, ...change }] }).success).toBe(false);
  }
});
