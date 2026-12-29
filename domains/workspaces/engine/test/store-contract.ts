import { expect, test } from "vitest";
import {
  MemoryStore,
  service,
  type RequestContext,
  type Hooks,
  type WorkspaceStore,
} from "../src/index.ts";

const noop = async () => {};
export function storeContract(factory: (now: () => number) => Promise<WorkspaceStore>) {
  const base = { application: "ledger", tenant: "east" };
  const uat = { ...base, scope: { kind: "uat", workspaceId: "one" } } as const;
  const smoke = { ...base, scope: { kind: "smoke", workspaceId: "one", runId: "r" } } as const;
  const request = { ...uat, actor: "az", sessionId: "s", requestId: "q" };
  const live = { ...request, scope: { kind: "live" } } as const;
  const route = { issuer: "api", operation: "save", payload: "hello" };
  async function fixture(input: RequestContext = request) {
    let time = 1000;
    const now = () => time;
    const store = await factory(now);
    await store.create(uat);
    await store.create(smoke, 2000);
    await Promise.all([uat, smoke].map(async (t) => store.membership(t, "az", true)));
    const key = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, [
      "sign",
      "verify",
    ]);
    const auth: { roles: string[] | null } = { roles: ["author", "reader"] };
    const make = (name: string) =>
      service({
        ...base,
        name,
        now,
        store,
        replay: new MemoryStore(now),
        keys: { key: () => key },
        identity: { authorize: () => auth.roles },
      });
    const api = make("api"),
      worker = make("worker");
    const c = await api.enter(input);
    const envelope = await api.send(c, {
      ...route,
      audience: "worker",
      keyId: "a",
      messageId: "1",
    });
    const run = (work = noop) => worker.receive(envelope, route, work);
    return {
      api,
      worker,
      make,
      c,
      store,
      envelope,
      auth,
      run,
      advance: (ms: number) => (time += ms),
    };
  }
  test("forged context", async () => {
    const { api, c } = await fixture();
    await expect(api.list({ ...c })).rejects.toThrow("unverified");
  });
  test("missing scope", async () => {
    const { api } = await fixture();
    await expect(
      // @ts-expect-error exercise absent scope from JS
      api.enter({ ...request, scope: undefined }),
    ).rejects.toThrow("missing scope");
  });
  test("pooled handlers ignore header overrides and isolate tenants in parallel", async () => {
    const { api } = await fixture();
    const pool = async (r: RequestContext, headers: Record<string, string>) => {
      const input = { ...r, headers };
      const c = await api.enter(input);
      await api.write(c, r.requestId);
      return c;
    };
    const contexts = await Promise.all(
      [request, live, { ...live, tenant: "west" }, { ...request, ...smoke }].map((r, i) =>
        pool({ ...r, requestId: String(i) }, { "x-workspace": "one", "x-scope": "live" }),
      ),
    );
    await Promise.all(
      contexts.map(async (c) => {
        expect(await api.list(c)).toEqual([c.requestId]);
      }),
    );
  });
  test("conflicting local scope", async () => {
    const { worker, envelope } = await fixture();
    await expect(worker.receive(envelope, route, noop, await worker.enter(live))).rejects.toThrow(
      "conflicting",
    );
  });
  test("tampered body", async () => {
    const { worker, envelope } = await fixture();
    await expect(
      worker.receive({ ...envelope, body: envelope.body.replace("east", "west") }, route, noop),
    ).rejects.toThrow("signature");
  });
  for (const field of ["audience", "issuer", "operation", "payload"]) {
    test("wrong " + field, async () => {
      const { make, envelope } = await fixture();
      await expect(
        make(field === "audience" ? "bad" : "worker").receive(
          envelope,
          { ...route, [field]: "bad" },
          noop,
        ),
      ).rejects.toThrow("route mismatch");
    });
  }
  test("expired envelope", async () => {
    const { advance, run } = await fixture();
    advance(300000);
    await expect(run()).rejects.toThrow("expired envelope");
  });
  test("ended live session", async () => {
    const { auth, run } = await fixture(live);
    auth.roles = null;
    await expect(run()).rejects.toThrow("ended session");
  });
  test("role downgrade", async () => {
    const { auth, run } = await fixture();
    auth.roles = ["reader"];
    await expect(run()).rejects.toThrow("roles changed");
  });
  test("revocation blocks reads and queued work even after rejoining", async () => {
    const { api, c, store, run } = await fixture();
    await store.membership(uat, c.actor, false);
    await expect(api.list(c)).rejects.toThrow("membership");
    await expect(run()).rejects.toThrow("membership");
    await store.membership(uat, c.actor, true);
    await expect(run()).rejects.toThrow("generation");
  });
  test("finished message cannot replay", async () => {
    const { run } = await fixture();
    await run();
    await expect(run()).rejects.toThrow("replay");
  });
  test("interrupted attempt waits for lease and retries with current authority", async () => {
    const { run, advance, auth } = await fixture();
    await expect(
      run(async () => {
        throw new Error("interrupted");
      }),
    ).rejects.toThrow("interrupted");
    await expect(run()).rejects.toThrow("replay");
    advance(30000);
    auth.roles = null;
    await expect(run()).rejects.toThrow("ended session");
    auth.roles = ["author", "reader"];
    await run();
  });
  test("write fenced at persistence after close", async () => {
    const { store, c } = await fixture();
    await store.close(uat);
    await expect(async () => store.write(c, "late", c.expires)).rejects.toThrow("inactive");
  });
  test("smoke needs expiry and cannot outlive it", async () => {
    const { store, advance, api } = await fixture();
    await expect(async () => store.create({ ...smoke, tenant: "west" })).rejects.toThrow("expiry");
    const c = await api.enter({ ...request, ...smoke });
    advance(1000);
    await store.expire(smoke);
    await expect(api.write(c, "late")).rejects.toThrow("inactive");
  });
  test("cleanup resumes in bounded batches and retains live and smoke rows", async () => {
    const { api, c, store } = await fixture();
    const others = await Promise.all([api.enter(live), api.enter({ ...request, ...smoke })]);
    await Promise.all(
      [c, c, c, ...others].map(async (ctx) => {
        await api.write(ctx, "keep");
      }),
    );
    await expect(async () => store.cleanup(uat, 1)).rejects.toThrow("still open");
    await store.close(uat);
    await expect(async () => store.cleanup(uat, 0)).rejects.toThrow("batch");
    expect(await store.cleanup(uat, 2)).toEqual({ deleted: 2, done: false });
    expect(await store.cleanup(uat, 2)).toEqual({ deleted: 1, done: true });
    await Promise.all(
      others.map(async (ctx) => {
        expect(await api.list(ctx)).toEqual(["keep"]);
      }),
    );
  });
  test("cleanup refuses live", async () => {
    const { store } = await fixture();
    // @ts-expect-error exercise the runtime check too
    await expect(async () => store.cleanup(live, 1)).rejects.toThrow("workspace required");
  });
  test("delivery and business metrics", async () => {
    const { api, c } = await fixture();
    const included: boolean[] = [];
    const h: Hooks = {
      status: () => {},
      trace: () => {},
      metrics: (b) => included.push(b),
      capture: (_, t) => t === "sink",
    };
    await api.observe(c, h);
    await expect(api.delivery(c, h)).rejects.toThrow("capture required");
    await expect(api.delivery(c, h, "external")).rejects.toThrow("capture required");
    expect(await api.delivery(c, h, "sink")).toEqual({ kind: "capture", target: "sink" });
    const real = await api.enter(live);
    await api.observe(real, h);
    expect(await api.delivery(real, h)).toEqual({ kind: "real" });
    expect(included).toEqual([false, true]);
  });
  test("an old worker cannot write once a retry owns the lease", async () => {
    const { worker, advance, envelope, run } = await fixture();
    await expect(
      worker.receive(envelope, route, async (c) => {
        advance(30000);
        await run();
        await worker.write(c, "duplicate");
      }),
    ).rejects.toThrow("unverified");
  });
  test("late completion wins only if no retry has taken over", async () => {
    const { run, advance } = await fixture();
    await run(async () => {
      advance(30000);
    });
    await expect(run()).rejects.toThrow("replay");
  });
  test("small clock differences do not reject a new message", async () => {
    const { advance, run } = await fixture();
    advance(-1);
    await expect(run()).resolves.toBeUndefined();
  });
  test("a follow-up can outlive its sender's attempt", async () => {
    const { api, worker, envelope, advance } = await fixture();
    const sent: (typeof envelope)[] = [];
    await worker.receive(envelope, route, async (c) => {
      sent.push(await worker.send(c, { ...route, audience: "api", keyId: "a", messageId: "2" }));
    });
    advance(30000);
    const [next] = sent;
    if (!next) throw new Error("missing message");
    await expect(api.receive(next, { ...route, issuer: "worker" }, noop)).resolves.toBeUndefined();
  });
  test("live and other tenants can reuse a UAT message id", async () => {
    const { api, worker, run } = await fixture();
    await run();
    await Promise.all(
      [live, { ...live, tenant: "west" }].map(async (r) => {
        const e = await api.send(await api.enter(r), {
          ...route,
          audience: "worker",
          keyId: "a",
          messageId: "1",
        });
        await expect(worker.receive(e, route, noop)).resolves.toBeUndefined();
      }),
    );
  });
  test("removing another member preserves queued work", async () => {
    const { store, run } = await fixture();
    await store.membership(uat, "jo", true);
    await store.membership(uat, "jo", false);
    await expect(run()).resolves.toBeUndefined();
  });
  test("new permissions do not expand the original job", async () => {
    const { worker, auth, envelope } = await fixture();
    auth.roles = ["reader", "author", "admin"];
    await worker.receive(envelope, route, async (c) => {
      expect(c.roles).toEqual(["author", "reader"]);
    });
  });
}

export { sessionContract } from "./session-contract.ts";
