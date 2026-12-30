import { expect, test, vi } from "vitest";
import { MemoryStore, service } from "@slashsuite/smokeslash-workspaces";
import {
  captureService,
  encodeRequest,
  MemoryCaptureStore,
  type Provider,
} from "@slashsuite/smokeslash-capture";
import { inspect, listing } from "../src/inspection";

const link = "https://example.invalid/first-secret";
const route = { provider: "mail", operation: "send" };
const target = { application: "local", scope: { kind: "uat", workspaceId: "dock" } } as const;
const other = { ...target, scope: { ...target.scope, workspaceId: "other" } };
const list = { action: "list", filters: {} };
const provider: Provider = {
  name: route.provider,
  operations: [route.operation, "www.example.invalid"],
  refusal: { status: 400, body: null },
  handle: () => ({
    accepted: true,
    response: { status: 200, body: { token: "response-secret" } },
    message: {
      recipients: ["www.example.invalid/name"],
      content: link + " [link:55] [link:-1] [link:0] www.example.invalid/body",
      template: { name: "private", language: "private", variables: ["custom://second-secret"] },
      attachments: [
        { name: "www.example.invalid/file", mediaType: "private", sha256: "private", size: 7 },
      ],
      resource: "private",
      extra: "https://extra.invalid",
    },
  }),
};

async function setup(sourceProvider = provider) {
  const spaces = new MemoryStore();
  const at = Date.now();
  let now = at;
  const store = new MemoryCaptureStore(spaces, () => now);
  const key = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
  const roles = new Map([
    ["both", ["inspect", "reveal"]],
    ["reader", ["inspect"]],
    ["revealer", ["reveal"]],
    ["sender", []],
  ]);
  const options = {
    application: target.application,
    store: spaces,
    replay: spaces,
    keys: { key: () => key },
    identity: { authorize: ({ actor }: { actor: string }) => roles.get(actor) ?? null },
  };
  const sender = service({ ...options, name: "sender" });
  const workspaces = service({ ...options, name: "capture" });
  for (const workspace of [target, other]) {
    spaces.create(workspace);
    for (const actor of roles.keys()) spaces.membership(workspace, actor, true);
  }
  const api = captureService({
    workspaces,
    store,
    providers: [sourceProvider],
    issuers: ["sender"],
    inspectors: ["inspect"],
    revealers: ["reveal"],
    now: () => now,
    retentionMs: 60000,
  });
  async function seed(operation: string) {
    const source = await sender.enter({
      ...target,
      actor: "sender",
      sessionId: "source",
      requestId: "source-secret",
    });
    const payload = encodeRequest({ body: "raw-secret", idempotencyKey: "key-secret" });
    const envelope = await sender.send(source, {
      audience: "capture",
      operation: "mail." + operation,
      payload,
      keyId: "key",
      messageId: crypto.randomUUID(),
    });
    return (await api.accept({ provider: "mail", operation, issuer: "sender", envelope, payload }))
      .captureId;
  }
  const id = await seed("send");
  const lookup = vi.spyOn(api, "reveal");
  function login(
    actor: string,
    scope: Parameters<typeof workspaces.enter>[0]["scope"] = target.scope,
  ) {
    const version = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const host = {
      api,
      resolve: async () => ({
        version,
        workspace: "Dock",
        expiresAt: Date.now() + 60000,
        check: workspaces.check,
        context: await workspaces.enter({
          ...target,
          scope,
          actor,
          sessionId,
          requestId: crypto.randomUUID(),
        }),
      }),
    };
    const reveal = { action: "reveal", id, index: 0, version };
    return { host, reveal };
  }
  return {
    login,
    lookup,
    at,
    id,
    seed,
    roles,
    spaces,
    expire: () => {
      now += 90000;
    },
  };
}

test("only bounded metadata and placeholders leave the server", async () => {
  const { login, id, seed, at } = await setup();
  const { host, reveal } = login("both");
  const unsafe = await seed("www.example.invalid");
  const response = await inspect(host, list);
  expect(response.status).toBe(200);
  const { records } = listing.parse(response.data);
  expect(records).toEqual([
    {
      id,
      ...route,
      attempt: 1,
      at,
      outcome: "accepted",
      recipients: 1,
      attachments: 1,
      markers: [0, 1, 55],
    },
    expect.objectContaining({ id: unsafe, operation: "hidden" }),
  ]);
  expect(JSON.stringify(response)).not.toMatch(/secret|www|private|invalid|:\/\//);
  expect(await inspect(host, reveal)).toEqual({ status: 200, data: { value: link } });
  expect(await inspect(host, { ...reveal, index: 55 })).toEqual({ status: 403 });
});

test.each([
  { provider: "mai" },
  { operation: "sen" },
  { requestId: "source-secre" },
  { idempotencyKey: "key-secre" },
])("a filter prefix cannot match a capture: %o", async (filters) => {
  const { login } = await setup();
  const { host } = login("reader");
  const response = await inspect(host, { action: "list", filters });
  expect(response).toMatchObject({ status: 200, data: { records: [] } });
});

test("higher literal markers cannot displace a genuine first link", async () => {
  const literals = Array.from({ length: 100 }, (_, i) => `[link:${i + 1}]`).join(" ");
  const { login } = await setup({
    ...provider,
    handle: () => ({
      accepted: true,
      response: { status: 200, body: null },
      message: { recipients: [literals], content: link, attachments: [] },
    }),
  });
  const { host, reveal } = login("both");
  const { records } = listing.parse((await inspect(host, list)).data);
  expect(records[0]?.markers).toEqual(Array.from({ length: 100 }, (_, i) => i));
  expect(await inspect(host, reveal)).toEqual({ status: 200, data: { value: link } });
});

test("a session cannot choose its scope, authority, filter names or link index type", async () => {
  const { login, lookup } = await setup();
  const { host, reveal } = login("both");
  const requests = [
    { ...list, scope: other.scope },
    { ...list, filters: { actor: "both" } },
    { ...reveal, roles: ["inspect"] },
    { ...reveal, index: -1 },
    { ...reveal, index: "0" },
    { ...reveal, index: 0.5 },
    { ...reveal, index: 100 },
  ];
  await Promise.all(
    requests.map(async (request) => {
      expect(await inspect(host, request)).toEqual({ status: 400 });
    }),
  );
  expect(lookup).not.toHaveBeenCalled();
  expect(await inspect({ ...host, resolve: async () => undefined }, list)).toEqual({ status: 401 });
});

test("each reveal requires both roles even for a known id", async () => {
  const { login, lookup, roles } = await setup();
  const reader = login("reader");
  const revealer = login("revealer");
  expect((await inspect(reader.host, list)).status).toBe(200);
  expect(await inspect(reader.host, reader.reveal)).toEqual({ status: 403 });
  lookup.mockClear();
  expect(await inspect(revealer.host, list)).toEqual({ status: 403 });
  expect(await inspect(revealer.host, revealer.reveal)).toEqual({ status: 403 });
  const { host, reveal } = login("both");
  expect((await inspect(host, list)).status).toBe(200);
  roles.set("both", ["reveal"]);
  expect(await inspect(host, reveal)).toEqual({ status: 403 });
  expect(lookup).not.toHaveBeenCalled();
});

test("live, changed sessions, another workspace and expired captures fail before lookup", async () => {
  const { login, lookup, expire } = await setup();
  const live = login("both", { kind: "live" });
  expect(await inspect(live.host, list)).toEqual({ status: 403 });
  expect(await inspect(live.host, live.reveal)).toEqual({ status: 403 });
  const { host, reveal } = login("both");
  const changed = login("both", other.scope);
  expect(await inspect(changed.host, reveal)).toEqual({ status: 409 });
  expect(await inspect(changed.host, changed.reveal)).toEqual({ status: 410 });
  expire();
  expect(await inspect(host, reveal)).toEqual({ status: 410 });
  expect(await inspect(host, list)).toMatchObject({ data: { records: [] } });
  expect(lookup).not.toHaveBeenCalled();
});

test("membership lost while the service returns a link suppresses the original", async () => {
  const { login, spaces } = await setup();
  const { host, reveal } = login("both");
  const real = host.api.reveal.bind(host.api);
  host.api.reveal = async (...args) => {
    const value = await real(...args);
    spaces.membership(target, "both", false);
    return value;
  };
  expect(await inspect(host, reveal)).toEqual({ status: 403 });
});

test("an unavailable list returns a generic error without provider details", async () => {
  const { login } = await setup();
  const { host } = login("both");
  host.api.list = async () => {
    throw new Error("offline " + link);
  };
  expect(await inspect(host, list)).toEqual({ status: 500 });
});
