import { expect, it, vi } from "vitest";
import { MemoryStore, service, type Context } from "@slashsuite/smokeslash-workspaces";
import { captureService, encodeRequest, MemoryCaptureStore, type Target } from "../src/index.ts";
import { provider } from "./provider.ts";
import { storeContract } from "./store-contract.ts";

const route = { provider: "sample", operation: "send" };
const target: Target = {
  application: "app",
  tenant: "one",
  scope: { kind: "smoke", workspaceId: "box", runId: "run" },
};
const fault = { ...route, kind: "refuse" } as const;
const url = "https://example.invalid/o'brien?token=private";
async function setup(now = () => 1) {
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
  function host(application: string) {
    const workspaces = service({ ...options, application, name: "capture" });
    const api = captureService({
      workspaces,
      now,
      store,
      providers: [provider, { ...provider, name: "other" }],
      issuers: ["sender"],
      inspectors: ["inspect"],
      revealers: ["reveal"],
      retentionMs: 100,
    });
    return { workspaces, api };
  }
  const { api, workspaces } = host(target.application);
  const sender = service({ ...options, application: target.application, name: "sender" });
  function create(t: Target) {
    spaces.create(t, t.scope.kind === "smoke" ? now() + 200000 : undefined);
    for (const actor of ["admin", "inspect", "reveal"]) spaces.membership(t, actor, true);
  }
  create(target);
  const request = { ...target, sessionId: "session", requestId: "request", actor: "admin" };
  const c = await workspaces.enter(request);
  const source = await sender.enter(request);
  async function sign(body: unknown = url, idempotencyKey?: string, context: Context = source) {
    const payload = encodeRequest({
      body,
      ...(idempotencyKey !== undefined && { idempotencyKey }),
    });
    const envelope = await sender.send(context, {
      audience: "capture",
      operation: "sample.send",
      payload,
      keyId: "key",
      messageId: crypto.randomUUID(),
    });
    return { ...route, issuer: "sender", payload, envelope };
  }
  return {
    api,
    sign,
    c,
    store,
    spaces,
    source,
    sender,
    request,
    workspaces,
    create,
    host,
    target,
    close: () => spaces.close(target),
    rejoin: () => {
      spaces.membership(target, "admin", false);
      spaces.membership(target, "admin", true);
    },
  };
}
storeContract(setup);

it("lists redacted metadata and reveals individual originals", async () => {
  const { api, c, sign, workspaces, request } = await setup();
  const { captureId } = await api.accept(await sign("visit (see " + url + ".)", "key"));
  const rows = await api.list(c, { ...route, requestId: "request", idempotencyKey: "key" });
  expect(rows).toMatchObject([
    {
      id: captureId,
      actor: "admin",
      issuer: "sender",
      attempt: 1,
      at: 1,
      idempotencyKey: "key",
      outcome: "accepted",
      message: {
        recipients: ["test@example.invalid"],
        content: "visit (see [link:0].)",
        template: { variables: ["[link:1]"] },
        attachments: [{ name: "example.txt", size: 0, mediaType: "text/plain" }],
      },
    },
  ]);
  expect(JSON.stringify(rows)).not.toContain("://");
  expect(rows[0]).not.toHaveProperty("links");
  expect(await api.list(c, { operation: "other" })).toEqual([]);
  const revealer = await workspaces.enter({ ...request, actor: "reveal" });
  expect(await api.reveal(revealer, captureId, 0)).toBe(url);
  expect(await api.reveal(revealer, captureId, 1)).toBe("custom+app://private");
});

it("suppresses concurrent retries, refuses conflicts and delivers every unkeyed call", async () => {
  const { api, c, sign } = await setup();
  const [a, b] = await Promise.all([1, 2].map(async () => api.accept(await sign(url, "k"))));
  expect(a).toMatchObject({ kind: "response", response: { status: 201 } });
  if (a?.kind !== "response") throw new Error("expected response");
  expect(b).toMatchObject({ response: a.response });
  expect(await api.accept(await sign("changed", "k"))).toMatchObject({ response: { status: 409 } });
  await api.accept(await sign());
  await api.accept(await sign());
  expect((await api.list(c)).map((e) => e.outcome)).toEqual([
    "accepted",
    "duplicate",
    "refused",
    "accepted",
    "accepted",
  ]);
});

it("leaves refused keys free and recovers the original response after timeout", async () => {
  const { api, c, sign } = await setup();
  expect(await api.accept(await sign(null, "key"))).toMatchObject({ response: { status: 400 } });
  await api.inject(c, fault);
  expect(await api.accept(await sign(url, "key"))).toMatchObject({ response: { status: 503 } });
  await api.inject(c, { ...fault, kind: "timeout" });
  expect(await api.accept(await sign(url, "key"))).toMatchObject({ kind: "timeout" });
  const retry = await api.accept(await sign(url, "key"));
  const rows = await api.list(c);
  expect(rows.map((e) => e.outcome)).toEqual(["refused", "refused", "timeout", "duplicate"]);
  expect(rows[3]?.attempt).toBe(4);
  expect(retry).toMatchObject({ response: rows[2]?.response });
});

it("returns callback data to a local handler without fetch", async () => {
  const { api, c, sign, store } = await setup();
  using fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network"));
  const { captureId } = await api.accept(await sign());
  const handler = vi.fn<(payload: unknown) => void>();
  handler(await api.callback(c, captureId, "sent"));
  expect(handler).toHaveBeenCalledWith({ id: captureId, event: "sent", now: 1 });
  expect(store.read(c).at(-1)).toMatchObject({ type: "callback", captureId, event: "sent" });
  expect(fetchSpy).not.toHaveBeenCalled();
});

it("isolates application, tenant, workspace, scope tag and run", async () => {
  const { api, sign, create, host, request } = await setup();
  const { captureId } = await api.accept(await sign());
  const others: Target[] = [
    { ...target, application: "another" },
    { ...target, tenant: "two" },
    { ...target, scope: { kind: "smoke", workspaceId: "other", runId: "run" } },
    { ...target, scope: { kind: "uat", workspaceId: "box" } },
    { ...target, scope: { kind: "smoke", workspaceId: "box", runId: "two" } },
  ];
  await Promise.all(
    others.map(async (t) => {
      create(t);
      const other = host(t.application);
      const c = await other.workspaces.enter({ ...request, ...t });
      expect(await other.api.list(c)).toEqual([]);
      await expect(other.api.reveal(c, captureId, 0)).rejects.toThrow(/missing capture/);
      await expect(other.api.callback(c, captureId, "sent")).rejects.toThrow(/missing capture/);
    }),
  );
});

it("checks service identity, scope and roles on every inspection", async () => {
  const { api, sign, c, request, source, workspaces } = await setup();
  const { captureId } = await api.accept(await sign());
  const enter = (actor: string) => workspaces.enter({ ...request, actor });
  const live = await workspaces.enter({ ...request, scope: { kind: "live" } });
  await Promise.all(
    [source, { ...c }, { ...c, actor: "forged" }, live].map(async (bad) => {
      await expect(api.list(bad)).rejects.toThrow(/unverified context|access denied/);
      await expect(api.inject(bad, fault)).rejects.toThrow(/unverified context|access denied/);
      await expect(api.callback(bad, captureId, "sent")).rejects.toThrow(
        /unverified context|access denied/,
      );
      await expect(api.reveal(bad, captureId, 0)).rejects.toThrow(
        /unverified context|access denied/,
      );
    }),
  );
  const reveal = await enter("reveal");
  await expect(api.list(reveal)).rejects.toThrow(/access denied/);
  await expect(api.inject(reveal, fault)).rejects.toThrow(/access denied/);
  await expect(api.callback(reveal, captureId, "sent")).rejects.toThrow(/access denied/);
  await expect(api.reveal(await enter("inspect"), captureId, 0)).rejects.toThrow(/access denied/);
});

it("binds the signed provider and rejects tampering, live and replay", async () => {
  const { api, sign, c, sender, request } = await setup();
  const input = await sign();
  await Promise.all(
    [
      { issuer: "unknown" },
      { provider: "unknown" },
      { operation: "unknown" },
      { provider: "other" },
      { payload: input.payload + " " },
    ].map(async (change) => {
      await expect(api.accept({ ...input, ...change })).rejects.toThrow(
        /unknown issuer|unknown route|route mismatch/,
      );
    }),
  );
  const live = await sender.enter({ ...request, scope: { kind: "live" } });
  const liveInput = await sign(url, "k", live);
  await expect(api.accept(liveInput)).rejects.toThrow(/workspace required/);
  expect(await api.list(c)).toEqual([]);
  await api.accept(input);
  await expect(api.accept(input)).rejects.toThrow("replay");
  expect(await api.list(c)).toHaveLength(1);
});

it.each([
  ["workspace", "inactive workspace"],
  ["envelope", "expired envelope"],
  ["unavailable", "capture required"],
])("fails closed for %s", async (reason, error) => {
  let time = 1;
  const { api, source, sender, sign, store } = await setup(() => time);
  const job = await sign();
  const real = vi.fn<() => void>();
  const append = vi.spyOn(store, "transact");
  const hooks = {
    capture: () => reason !== "unavailable",
    status: vi.fn<() => void>(),
    trace: vi.fn<() => void>(),
    metrics: vi.fn<() => void>(),
  };
  async function deliver() {
    const result = await sender.delivery(source, hooks, "sample");
    if (result.kind === "real") return real();
    if (reason === "workspace") time += 200000;
    if (reason === "envelope") time += 300000;
    return api.accept(job);
  }
  await expect(deliver()).rejects.toThrow(error);
  expect(real).not.toHaveBeenCalled();
  expect(append).not.toHaveBeenCalled();
});

it("expires captures and faults together", async () => {
  let time = 1;
  const { api, sign, c, store } = await setup(() => time);
  await api.accept(await sign());
  await api.inject(c, fault);
  time += 100;
  expect(await api.list(c)).toEqual([]);
  expect(store.purge(1)).toBe(1);
  expect(store.purge(2)).toBe(1);
});

it("consumes a queued refusal on a keyed retry and counts unkeyed attempts separately", async () => {
  const { api, c, sign } = await setup();
  await api.accept(await sign(url, "k"));
  await api.inject(c, fault);
  expect(await api.accept(await sign(url, "k"))).toMatchObject({ response: { status: 503 } });
  expect(await api.accept(await sign())).toMatchObject({ response: { status: 201 } });
  expect((await api.list(c)).at(-1)?.attempt).toBe(1);
});

it("redacts a Markdown label and its destination separately", async () => {
  const { api, c, sign } = await setup();
  const { captureId } = await api.accept(await sign("[https://a.invalid/c](https://[::1]/x)"));
  expect((await api.list(c))[0]?.message?.content).toBe("[[link:0]]([link:1])");
  expect(await api.reveal(c, captureId, 0)).toBe("https://a.invalid/c");
  expect(await api.reveal(c, captureId, 1)).toBe("https://[::1]/x");
});
