import { test, expect } from "vitest";
import {
  service,
  MemoryStore,
  type RequestContext,
  type WorkspaceStore,
  type Context,
  type Hooks,
} from "../src/index.ts";

const base = {
  application: "ledger",
  tenant: "north",
  actor: "pat",
  requestId: "r",
  sessionId: "first",
};
const live = { kind: "live" } as const;
const uat = { kind: "uat", workspaceId: "review" } as const;
const first = { ...base, scope: live };
const other = { ...first, sessionId: "other" };
const colleague = { ...first, actor: "sam", sessionId: "second" };
const preview = { ...base, sessionId: "preview", scope: uat };
const shared = { ...preview, actor: "sam", sessionId: "shared" };
const smoke = (runId: string) => ({
  ...base,
  sessionId: runId,
  scope: { kind: "smoke", workspaceId: "review", runId } as const,
});
const requests = [first, other, colleague, preview, shared, smoke("one"), smoke("two")];
const route = { issuer: "api", operation: "save", payload: "body" };
const job = { ...route, audience: "worker", keyId: "key", messageId: "job" };
type Factory = (
  now: () => number,
  requests: RequestContext[],
  pause: () => Promise<void>,
) => Promise<{
  store: WorkspaceStore;
  fixed: WorkspaceStore;
  recover: () => Promise<RequestContext>;
}>;

function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function setup(factory: Factory) {
  let time = 100;
  const now = () => time;
  const entered = barrier();
  const release = barrier();
  const { store, fixed, recover } = await factory(now, requests, async () => {
    entered.resolve();
    await release.promise;
  });
  await store.create(preview);
  await store.membership(preview, "pat", true);
  await store.membership(preview, "sam", true);
  await Promise.all(
    ["one", "two"].map(async (run) => {
      const t = smoke(run);
      await store.create(t, 100000);
      await store.membership(t, "pat", true);
    }),
  );
  const key = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
  const make = (name: string) =>
    service({
      application: "ledger",
      name,
      now,
      store,
      keys: { key: () => key },
      replay: new MemoryStore(now),
      identity: { authorize: () => ["reader"] },
      switching: {
        lifetimeMs: 60000,
        permitted: () => [live, uat, { kind: "uat", workspaceId: "missing" }],
      },
    });
  const api = make("api");
  return {
    api,
    worker: make("worker"),
    store,
    fixed,
    recover,
    entered,
    release,
    advance: (ms: number) => (time += ms),
  };
}

export function sessionContract(factory: Factory) {
  test("direct persistence cannot downgrade a bound context after a switch", async () => {
    const { api, fixed } = await setup(factory);
    const c = await api.enter(first);
    const next = await api.enter(await api.switchTo(c, uat));
    const fixedApi = service({
      application: "ledger",
      name: "fixed",
      store: fixed,
      replay: new MemoryStore(),
      identity: { authorize: () => [] },
      keys: { key: async () => Promise.reject(new Error("unused")) },
    });
    await expect(fixedApi.enter(c)).rejects.toThrow("session fence required");
    await expect(async () => fixed.write(c, "late", c.expires)).rejects.toThrow(
      "session fence required",
    );
    await expect(async () => fixed.list(c)).rejects.toThrow("session fence required");
    const traces: unknown[] = [];
    await api.observe(next, {
      status: () => {},
      metrics: () => {},
      capture: () => true,
      trace: (t) => traces.push(t),
    });
    expect(traces).toHaveLength(1);
    expect(traces[0]).not.toHaveProperty("sessionId");
    expect(JSON.stringify(traces)).not.toContain(next.sessionId);
  });
  test("expiry during a paused write rolls it back", async () => {
    const { api, entered, release, advance } = await setup(factory);
    const c = await api.enter(await api.switchTo(await api.enter(first), uat));
    const pending = api.write(c, "paused");
    await Promise.race([entered.promise, pending])
      .then(() => advance(60000))
      .finally(release.resolve);
    await expect(pending).rejects.toThrow("stale session");
    expect(await api.list(await api.enter(shared))).toEqual([]);
  });
  test("one replacement wins, fences a pending write and invalidates only that session", async () => {
    const { api, worker, entered, release, recover, advance } = await setup(factory);
    const c = await api.enter(first);
    const form = await api.enter({ ...first, requestId: "form" });
    const independent = await Promise.all([other, colleague].map(api.enter));
    expect(await api.current(c)).toEqual({ scope: live, choices: [live, uat] });
    await Promise.all(
      [
        { actor: "sam" },
        { tenant: "east" },
        { application: "different" },
        { scope: uat },
        { sessionId: "fake" },
      ].map(async (spoof) => {
        await expect(api.enter({ ...first, ...spoof })).rejects.toThrow(
          /stale session|wrong application/,
        );
      }),
    );
    await expect(api.switchTo(c, { kind: "uat", workspaceId: "missing" })).rejects.toThrow(
      "denied",
    );
    const envelope = await api.send(c, job);
    const retry = () => worker.receive(envelope, route, async (ctx) => worker.write(ctx, "retry"));
    const pending = api.write(c, "paused");
    const races = await Promise.race([entered.promise, pending])
      .then(() => Promise.allSettled([api.switchTo(c, uat), api.switchTo(form, uat)]))
      .finally(release.resolve);
    await expect(pending).rejects.toThrow("stale session");
    expect(races.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(api.write(form, "form")).rejects.toThrow("stale session");
    await expect(worker.enter(first)).rejects.toThrow("stale session");
    await expect(retry()).rejects.toThrow("stale session");
    // Discard both responses. Only the authenticated host can recover the session.
    const recovered = await recover();
    expect(recovered.sessionId).not.toBe(first.sessionId);
    const next = await api.enter(recovered);
    expect(next.scope).toEqual(uat);
    expect(await api.list(next)).toEqual([]);
    await Promise.all(
      independent.map(async (ctx) => {
        expect((await api.current(ctx)).scope).toEqual(live);
        expect(await api.list(ctx)).toEqual([]);
      }),
    );
    advance(60000);
    await expect(api.check(next)).rejects.toThrow("stale session");
    await expect(api.switchTo(next, live)).rejects.toThrow("stale session");
  });
  test("a UAT switch fences a paused insert with unchanged membership", async () => {
    const { api, entered, release } = await setup(factory);
    const c = await api.enter(preview);
    const pending = api.write(c, "paused");
    const next = await Promise.race([entered.promise, pending])
      .then(() => api.switchTo(c, live))
      .finally(release.resolve);
    await expect(pending).rejects.toThrow("stale session");
    expect(await api.list(await api.enter(shared))).toEqual([]);
    expect(await api.list(await api.enter(next))).toEqual([]);
    await assertNoEffects(api, c, /stale session/);
  });
  test("revocation and regrant do not revive a failed attempt", async () => {
    const { api, worker, store, advance } = await setup(factory);
    const c = await api.enter(preview);
    const envelope = await api.send(c, job);
    await expect(
      worker.receive(envelope, route, async () => {
        throw new Error("retry");
      }),
    ).rejects.toThrow("retry");
    await store.membership(preview, "pat", false);
    await expect(api.check(c)).rejects.toThrow("membership");
    await store.membership(preview, "pat", true);
    await assertNoEffects(api, c, /generation/);
    advance(30001);
    await expect(
      worker.receive(envelope, route, (ctx) => worker.write(ctx, "retry")),
    ).rejects.toThrow("generation");
    expect(await api.list(await api.enter(shared))).toEqual([]);
  });
  test("concurrent portal, worker, cache, file, event, metric and capture paths", async () => {
    const { api, worker } = await setup(factory);
    const contexts = await Promise.all([first, preview, smoke("one"), smoke("two")].map(api.enter));
    await exercisePaths(api, worker, contexts);
    expect(await api.list(await api.enter(shared))).toEqual(["uat"]);
    const run = await api.enter(smoke("one"));
    expect((await api.current(run)).choices).toEqual([]);
    await expect(api.switchTo(run, live)).rejects.toThrow("denied");
  });
}

const key = (c: Context) => JSON.stringify([c.application, c.tenant, c.scope]);
const label = (c: Context) => (c.scope.kind === "smoke" ? c.scope.runId : c.scope.kind);
async function exercisePaths(
  api: ReturnType<typeof service>,
  worker: ReturnType<typeof service>,
  contexts: Context[],
) {
  const cache = new Map<string, string>(),
    files = new Map<string, string>();
  const metrics: string[] = [],
    captures: string[] = [],
    events: string[] = [];
  await Promise.all(
    contexts.map(async (c) => {
      const envelope = await api.send(c, job);
      await worker.receive(envelope, route, async (ctx) => {
        await worker.write(ctx, label(c));
        await worker.check(ctx);
        cache.set(key(ctx), label(c));
        await worker.check(ctx);
        files.set(key(ctx), label(c));
        await worker.check(ctx);
        events.push(key(ctx));
        const hooks: Hooks = {
          status: () => {},
          trace: () => {},
          metrics: (include) => {
            if (include) metrics.push(label(ctx));
          },
          capture: (checked) => {
            captures.push(key(checked));
            return true;
          },
        };
        await worker.observe(ctx, hooks);
        const decision = await worker.delivery(ctx, hooks, "fake");
        expect(decision.kind).toBe(c.scope.kind === "live" ? "real" : "capture");
      });
    }),
  );
  await Promise.all(
    contexts.map(async (c) => {
      expect(await api.list(c)).toEqual([label(c)]);
      await api.check(c);
      expect(cache.get(key(c))).toBe(label(c));
      await api.check(c);
      expect(files.get(key(c))).toBe(label(c));
    }),
  );
  expect(metrics).toEqual(["live"]);
  expect(events).toHaveLength(contexts.length);
  expect(new Set(events)).toEqual(new Set(contexts.map(key)));
  expect(captures).toHaveLength(contexts.length - 1);
  expect(new Set(captures)).toEqual(new Set(contexts.slice(1).map(key)));
}

async function assertNoEffects(api: ReturnType<typeof service>, c: Context, reason: RegExp) {
  const effects: string[] = [];
  const hooks: Hooks = {
    status: () => effects.push("status"),
    trace: () => effects.push("trace"),
    metrics: () => effects.push("metric"),
    capture: () => {
      effects.push("capture");
      return true;
    },
  };
  await expect(api.current(c)).rejects.toThrow(reason);
  await expect(api.list(c)).rejects.toThrow(reason);
  await expect(api.send(c, job)).rejects.toThrow(reason);
  await expect(api.observe(c, hooks)).rejects.toThrow(reason);
  await expect(api.delivery(c, hooks, "fake")).rejects.toThrow(reason);
  expect(effects).toEqual([]);
}
