import { expect, test } from "vitest";
import { MemoryStore, service } from "@slashsuite/smokeslash-workspaces";
import {
  captureService,
  encodeRequest,
  type CaptureStore,
  type Entry,
} from "@slashsuite/smokeslash-capture";
import {
  calendarProvider,
  gmailProvider,
  whatsappProvider,
} from "@slashsuite/smokeslash-capture-api";
import {
  app,
  blocked,
  captures,
  lifecycle,
  open,
  other,
  owner,
  pauseAppend,
  request,
} from "./fixture.ts";

const now = () => 1;
const link = "https://example.invalid/invite?token=synthetic-private";
const message = {
  messaging_product: "whatsapp",
  to: "+15550100123",
  type: "text",
  text: { body: "Join " + link },
};
async function harness() {
  const { store } = await open();
  const key = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
  const options = {
    now,
    application: request.application,
    store: lifecycle(now),
    replay: new MemoryStore(now),
    keys: { key: () => key },
    identity: { authorize: ({ sessionId }: { sessionId: string }) => [sessionId] },
  };
  const sender = service({ ...options, name: "sender" });
  const workspaces = service({ ...options, name: "capture" });
  const source = await sender.enter(request);
  const inspect = await workspaces.enter({ ...request, sessionId: "inspect" });
  const reveal = await workspaces.enter({ ...request, sessionId: "reveal" });
  function worker(log: CaptureStore) {
    return captureService({
      store: log,
      now,
      workspaces,
      issuers: ["sender"],
      inspectors: ["inspect"],
      revealers: ["reveal"],
      providers: [gmailProvider, calendarProvider, whatsappProvider],
    });
  }
  async function sign(provider: string, operation: string, body: unknown, idempotencyKey = "key") {
    const payload = encodeRequest({ body, idempotencyKey });
    const envelope = await sender.send(source, {
      audience: "capture",
      operation: provider + "." + operation,
      payload,
      keyId: "key",
      messageId: crypto.randomUUID(),
    });
    return { provider, operation, issuer: "sender", envelope, payload };
  }
  return { inspect, reveal, worker, sign, api: worker(store), peer: worker(captures(other)) };
}

async function race(inject: boolean) {
  const { api, worker, peer, sign, inspect } = await harness();
  if (inject)
    await api.inject(inspect, { provider: "whatsapp", operation: "text", kind: "refuse" });
  const first = pauseAppend(now);
  const input = () => sign("whatsapp", "text", message);
  const writing = worker(first.store).accept(await input());
  let second;
  try {
    await Promise.race([first.entered, writing]);
    second = peer.accept(await input());
    await blocked(app, "advisory");
  } finally {
    first.resume();
  }
  const [a, b] = await Promise.all([writing, second]);
  const rows = await peer.list(inspect);
  expect(rows.map((row) => row.attempt)).toEqual([1, 2]);
  expect(rows.map((row) => row.outcome)).toEqual(
    inject ? ["refused", "accepted"] : ["accepted", "duplicate"],
  );
  return { a, b, rows, peer, sign };
}

test("one worker consumes the pending refusal", async () => {
  const { rows } = await race(true);
  expect(rows.filter((row) => row.fault)).toHaveLength(1);
});

test("one worker wins the first keyed delivery and a conflicting retry gets 409", async () => {
  const { a, b, rows, peer, sign } = await race(false);
  expect(a).toMatchObject({ kind: "response" });
  expect(b).toMatchObject({ kind: "response", response: rows[0]?.response });
  const changed = await sign("whatsapp", "text", { ...message, text: { body: "changed" } });
  expect(await peer.accept(changed)).toMatchObject({ response: { status: 409 } });
});

test("built-in responses round trip, private links require reveal and callbacks persist", async () => {
  const { api, peer, inspect, reveal, sign } = await harness();
  const raw = Buffer.from("To: amy@example.invalid\r\nSubject: Test\r\n\r\nJoin " + link).toString(
    "base64url",
  );
  const gmail = await api.accept(await sign("gmail", "send", { raw }));
  const event = await api.accept(
    await sign("calendar", "create", {
      summary: "meet",
      description: link,
      start: { date: "2026-12-28" },
      end: { date: "2026-12-29" },
    }),
  );
  const whatsapp = await api.accept(await sign("whatsapp", "text", message));
  const visible = await peer.list(inspect);
  expect(visible.map((c) => c.outcome)).toEqual(["accepted", "accepted", "accepted"]);
  expect(JSON.stringify(visible)).not.toContain("synthetic-private");
  await Promise.all(
    [gmail, event, whatsapp].map(async (reply, i) => {
      if (reply.kind !== "response") throw new Error("missing response");
      expect(visible[i]?.response).toStrictEqual(reply.response);
      expect(visible[i]?.message?.content).toContain("[link:0]");
      await expect(peer.reveal(inspect, reply.captureId, 0)).rejects.toThrow("access denied");
      expect(await peer.reveal(reveal, reply.captureId, 0)).toBe(link);
    }),
  );
  await expect(peer.list(reveal)).rejects.toThrow("access denied");
  const callback = await peer.callback(inspect, whatsapp.captureId, "delivered");
  expect(callback).toMatchObject({ object: "whatsapp_business_account" });
  expect(JSON.stringify(callback)).not.toContain("synthetic-private");
  expect((await captures().read(inspect)).at(-1)).toMatchObject({
    type: "callback",
    captureId: whatsapp.captureId,
    event: "delivered",
  });
});

function capture(body: unknown): Entry {
  return {
    type: "capture",
    id: "id",
    at: 1,
    expiresAt: 20,
    provider: "custom",
    operation: "test",
    requestId: "req",
    actor: "amy",
    issuer: "sender",
    attempt: 1,
    digest: "digest",
    outcome: "accepted",
    links: [link],
    response: { status: 200, body },
  };
}

test("keeps JSON values intact and rejects unsupported data without a partial append", async () => {
  const { store, c } = await open();
  const body = Object.freeze({
    nested: [null, true, 1.5, "\0\ud800", { key: [] }],
    ["__proto__"]: "data",
  });
  await store.transact(c, c.expires, () => capture(body));
  const cycle: unknown[] = [];
  cycle.push(cycle);
  const invalid = [
    undefined,
    NaN,
    Infinity,
    -0,
    1n,
    new Date(),
    new Map(),
    Object.setPrototypeOf(new Map([["key", 1]]), null),
    Object.setPrototypeOf(new Set(["value"]), Object.prototype),
    () => 1,
    Symbol(),
    [undefined],
    Array(2),
    cycle,
    { lost: undefined },
    { [Symbol()]: 1 },
    { toJSON: () => "changed" },
    Object.defineProperty({}, "hidden", { value: 1 }),
    {
      get x() {
        throw new Error(link);
      },
    },
  ];
  await Promise.all(
    invalid.map(async (value) => {
      await expect(store.transact(c, c.expires, () => capture(value))).rejects.toThrow(
        "lossless JSON",
      );
    }),
  );
  expect(await captures(other).read(c)).toStrictEqual([capture(body)]);
});

test("an insert failure exposes no bound payload or driver cause", async () => {
  const { store, c } = await open();
  await owner.unsafe(`revoke insert(expires_at,payload) on smokeslash_capture from ${app}`);
  try {
    const error: unknown = await store
      .transact(c, c.expires, () => capture({}))
      .catch((e: unknown) => e);
    expect(error).toEqual(new Error("capture append failed"));
    expect(Bun.inspect(error)).not.toContain("synthetic-private");
    expect(error).not.toHaveProperty("cause");
    expect(await store.read(c)).toEqual([]);
  } finally {
    await owner.unsafe(`grant insert(expires_at,payload) on smokeslash_capture to ${app}`);
  }
});
