import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import type { Target } from "@slashsuite/smokeslash-capture";
import { createGmailProvider, gmailProvider } from "../src/index.ts";
import {
  buildRawEmail,
  route,
  setupGmailCapture as setup,
  syntheticEmails,
  target,
  toBase64Url,
} from "./fixtures.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readSendBody(body: unknown) {
  if (!isRecord(body)) throw new Error("expected object body");
  const { id, threadId, labelIds } = body;
  if (typeof id !== "string" || typeof threadId !== "string" || !Array.isArray(labelIds)) {
    throw new Error("invalid Gmail send response");
  }
  return { id, threadId, labelIds };
}

function readErrorMessage(body: unknown): string {
  if (!isRecord(body) || !isRecord(body["error"]) || typeof body["error"]["message"] !== "string") {
    throw new Error("missing error message");
  }
  return body["error"]["message"];
}

it("accepts a valid Gmail raw send, mints 16-hex IDs, redacts links and never calls fetch", async () => {
  using fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network forbidden"));
  const { api, sign, inspector, workspaces, request } = await setup();

  const reply = await api.accept(await sign({ raw: syntheticEmails.plainWithLink() }));
  expect(reply.kind).toBe("response");
  if (reply.kind !== "response") throw new Error("expected response");

  expect(reply.response.status).toBe(200);
  const body = readSendBody(reply.response.body);
  expect(body.id).toMatch(/^[0-9a-f]{16}$/);
  expect(body.threadId).toBe(body.id);
  expect(body.labelIds).toEqual(["SENT"]);
  expect(JSON.stringify(reply.response)).not.toContain("secret-123");
  expect(JSON.stringify(reply.response)).not.toContain("example.invalid");

  expect(await api.list(inspector, route)).toMatchObject([
    {
      id: reply.captureId,
      outcome: "accepted",
      message: {
        recipients: ["alice@example.invalid"],
        content: "Subject: Smoke test invite\n\nJoin at [link:0].",
        attachments: [],
        resource: body.threadId,
      },
    },
  ]);

  const revealer = await workspaces.enter({ ...request, actor: "reveal" });
  expect(await api.reveal(revealer, reply.captureId, 0)).toBe(
    "https://example.invalid/invite?token=secret-123",
  );
  expect(fetchSpy).not.toHaveBeenCalled();
});

it("reuses threadId for replies in the same partition and returns 404 for unknown or cross-run threads", async () => {
  let seq = 0;
  const provider = createGmailProvider({ nextId: () => (++seq).toString(16).padStart(16, "0") });
  const { api, sign, create, sender, request } = await setup(provider);

  expect(await api.accept(await sign({ raw: syntheticEmails.plainWithLink() }))).toMatchObject({
    kind: "response",
    response: {
      status: 200,
      body: { id: "0000000000000001", threadId: "0000000000000001", labelIds: ["SENT"] },
    },
  });
  expect(
    await api.accept(
      await sign({ raw: syntheticEmails.plainWithLink(), threadId: "0000000000000001" }),
    ),
  ).toMatchObject({
    kind: "response",
    response: {
      status: 200,
      body: { id: "0000000000000002", threadId: "0000000000000001", labelIds: ["SENT"] },
    },
  });
  expect(
    await api.accept(
      await sign({ raw: syntheticEmails.plainWithLink(), threadId: "deadbeefcafebabe" }),
    ),
  ).toMatchObject({
    kind: "response",
    response: {
      status: 404,
      body: {
        error: { code: 404, status: "NOT_FOUND", message: "Requested entity was not found." },
      },
    },
  });

  const otherRun: Target = {
    ...target,
    scope: { kind: "smoke", workspaceId: "box", runId: "other-run" },
  };
  create(otherRun);
  const otherSource = await sender.enter({ ...request, ...otherRun });
  expect(
    await api.accept(
      await sign(
        { raw: syntheticEmails.plainWithLink(), threadId: "0000000000000001" },
        { context: otherSource },
      ),
    ),
  ).toMatchObject({
    kind: "response",
    response: { status: 404, body: { error: { status: "NOT_FOUND" } } },
  });
});

it("normalizes folded headers, To/Cc/Bcc recipients, encodings and multipart attachments", async () => {
  const { api, sign, inspector } = await setup();

  await api.accept(
    await sign(
      { raw: syntheticEmails.multiRecipientFolded(), labelIds: ["IGNORED"] },
      { resource: "sender@example.invalid" },
    ),
  );
  await api.accept(await sign({ raw: syntheticEmails.quotedPrintable() }, { resource: "me" }));
  await api.accept(await sign({ raw: syntheticEmails.base64Body() }));
  await api.accept(await sign({ raw: syntheticEmails.htmlOnly() }));

  const csv = "col,val\nalpha,1\n";
  const expectedHash = createHash("sha256").update(csv, "utf8").digest("hex");
  await api.accept(await sign({ raw: syntheticEmails.multipartMixedWithAttachment(csv) }));

  const rows = await api.list(inspector, route);
  expect(rows).toHaveLength(5);
  expect(rows[0]?.message).toMatchObject({
    recipients: [
      "alice@example.invalid",
      "bob@example.invalid",
      "carol@example.invalid",
      "dave@example.invalid",
    ],
    content: "Subject: Quarterly update\n\nHello team.",
  });
  expect(rows[0]?.response.body).toMatchObject({ labelIds: ["SENT"] });
  expect(rows[1]?.message?.content).toBe("Subject: Encoded\n\nHello world! Visit [link:0]");
  expect(rows[2]?.message?.content).toBe("Base64 body content");
  expect(rows[3]?.message?.content).toBe("<p>Check [link:0]</p>");
  expect(rows[4]?.message).toMatchObject({
    recipients: ["ops@example.invalid"],
    content: "Subject: Report attached\n\nPlain summary [link:0]",
    attachments: [
      {
        name: "metrics.csv",
        mediaType: "text/csv",
        size: Buffer.byteLength(csv, "utf8"),
        sha256: expectedHash,
      },
    ],
  });
});

it.each([
  ["non-object body", null, undefined, /JSON object/],
  ["missing raw", {}, undefined, /'raw'/],
  ["empty raw", { raw: "" }, undefined, /'raw'/],
  ["non-base64url raw", { raw: "not+valid/base64url!" }, undefined, /Invalid value for 'raw'/],
  [
    "invalid threadId",
    { raw: syntheticEmails.plainWithLink(), threadId: "not-hex" },
    undefined,
    /Invalid threadId/,
  ],
  [
    "invalid labelIds",
    { raw: syntheticEmails.plainWithLink(), labelIds: [123] },
    undefined,
    /labelIds/,
  ],
  ["invalid userId", { raw: syntheticEmails.plainWithLink() }, "not an email", /Invalid userId/],
  [
    "missing recipients",
    { raw: toBase64Url(buildRawEmail(["From: a@example.invalid", "Subject: hi"], "body")) },
    undefined,
    /Recipient address required/,
  ],
  [
    "invalid recipient",
    { raw: toBase64Url(buildRawEmail(["To: bad-address"], "body")) },
    undefined,
    /Invalid To header/,
  ],
  [
    "invalid From",
    { raw: toBase64Url(buildRawEmail(["From: not-email", "To: ok@example.invalid"], "body")) },
    undefined,
    /Invalid From header/,
  ],
  [
    "malformed header",
    { raw: toBase64Url(buildRawEmail(["NotAHeaderLine", "To: ok@example.invalid"], "body")) },
    undefined,
    /Malformed RFC 2822 headers/,
  ],
])("rejects %s with Gmail 400 INVALID_ARGUMENT", async (_label, body, resource, pattern) => {
  const { api, sign } = await setup();
  const reply = await api.accept(await sign(body, resource ? { resource } : {}));
  expect(reply).toMatchObject({
    kind: "response",
    response: {
      status: 400,
      body: {
        error: {
          code: 400,
          status: "INVALID_ARGUMENT",
          errors: [{ domain: "global", reason: "invalidArgument" }],
        },
      },
    },
  });
  if (reply.kind !== "response") throw new Error("expected response");
  expect(readErrorMessage(reply.response.body)).toMatch(pattern);
});

it("accepts valid unpadded and padded base64url and rejects malformed padding", async () => {
  const { api, sign, inspector } = await setup();
  const mod0 = buildRawEmail(["To: pad@example.invalid", "Subject: Pad"], "a");
  const [u0, u1, u2] = [toBase64Url(mod0), toBase64Url(`${mod0}1`), toBase64Url(`${mod0}12`)];
  expect([u0.length % 4, u1.length % 4, u2.length % 4]).toEqual([0, 2, 3]);

  const send = (raws: readonly string[]) =>
    Promise.all(raws.map(async (raw) => api.accept(await sign({ raw }))));
  const valid = [u0, u1, `${u1}==`, u2, `${u2}=`];
  expect(await send(valid)).toMatchObject(valid.map(() => ({ response: { status: 200 } })));
  const rows = await api.list(inspector, route);
  expect(rows).toHaveLength(5);
  expect(new Set(rows.map((r) => r.message?.content))).toEqual(
    new Set(["Subject: Pad\n\na", "Subject: Pad\n\na1", "Subject: Pad\n\na12"]),
  );

  const bad = ["==", "=", "A", "A=", "A=="]
    .map((s) => `${u0}${s}`)
    .concat(`${u1}=`, `${u1}===`, `${u2}==`, `${u0.slice(0, 4)}=${u0.slice(4)}`);
  expect(await send(bad)).toMatchObject(
    bad.map(() => ({
      response: {
        status: 400,
        body: { error: { status: "INVALID_ARGUMENT", message: "Invalid value for 'raw'" } },
      },
    })),
  );
});

it("enforces maxRawBytes before decode, unsupported operations and invalid options", async () => {
  expect(() => createGmailProvider({ maxRawBytes: 0 })).toThrow(/invalid maxRawBytes/);
  expect(gmailProvider.handle("draft", { body: {} }, [], 1)).toMatchObject({
    accepted: false,
    response: { status: 400, body: { error: { message: "Unsupported operation" } } },
  });
  const { api, sign } = await setup(createGmailProvider({ maxRawBytes: 64 }));
  const prefix = buildRawEmail(["To: big@example.invalid"], "");
  const exact64 = prefix + "x".repeat(64 - Buffer.byteLength(prefix));
  const okUrl = toBase64Url(exact64);
  expect(
    await Promise.all([okUrl, `${okUrl}==`].map(async (raw) => api.accept(await sign({ raw })))),
  ).toMatchObject([{ response: { status: 200 } }, { response: { status: 200 } }]);

  const over65 = toBase64Url(`${exact64}1`);
  const over = [
    over65,
    `${over65}=`,
    toBase64Url(`${exact64}12`),
    toBase64Url(`${prefix}${"x".repeat(128)}`),
  ];
  const signed = await Promise.all(over.map((raw) => sign({ raw })));
  using bufferFromSpy = vi.spyOn(Buffer, "from");
  expect(await Promise.all(signed.map((req) => api.accept(req)))).toMatchObject(
    over.map(() => ({
      response: { status: 400, body: { error: { message: "Message size exceeds limit" } } },
    })),
  );
  expect(bufferFromSpy).not.toHaveBeenCalled();
});

it("supports idempotent retries, conflict refusal, injected 503 refusal and timeout recovery", async () => {
  const { api, sign, inspector } = await setup();
  const raw = syntheticEmails.plainWithLink();

  expect(await api.accept(await sign({ raw: "" }, { idempotencyKey: "k1" }))).toMatchObject({
    response: { status: 400 },
  });
  await api.inject(inspector, { ...route, kind: "refuse" });
  expect(await api.accept(await sign({ raw }, { idempotencyKey: "k1" }))).toMatchObject({
    response: {
      status: 503,
      body: { error: { code: 503, status: "UNAVAILABLE", message: "Backend Error" } },
    },
  });
  await api.inject(inspector, { ...route, kind: "timeout" });
  expect(await api.accept(await sign({ raw }, { idempotencyKey: "k1" }))).toMatchObject({
    kind: "timeout",
  });
  const recovered = await api.accept(await sign({ raw }, { idempotencyKey: "k1" }));
  expect(recovered).toMatchObject({ kind: "response", response: { status: 200 } });
  const duplicate = await api.accept(await sign({ raw }, { idempotencyKey: "k1" }));
  expect(duplicate).toMatchObject({
    kind: "response",
    response: recovered.kind === "response" ? recovered.response : undefined,
  });
  expect(
    await api.accept(await sign({ raw: syntheticEmails.base64Body() }, { idempotencyKey: "k1" })),
  ).toMatchObject({ kind: "response", response: { status: 409 } });
});
