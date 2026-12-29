import { expect, test } from "vitest";
import { MemoryStore, service, type Hooks } from "../src/index.ts";

const live = {
  application: "books",
  actor: "staff",
  tenant: "east",
  requestId: "request",
  sessionId: "browser",
  scope: { kind: "live" },
} as const;
const preview = {
  ...live,
  sessionId: "staff-session",
  scope: { kind: "uat", workspaceId: "beta" },
} as const;
const config = (store: MemoryStore) => ({
  application: "books",
  name: "api",
  store,
  replay: store,
  identity: { authorize: () => ["reader"] },
  keys: {
    key: async () =>
      crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]),
  },
});
const hooks: Hooks = { trace: () => {}, status: () => {}, metrics: () => {}, capture: () => true };

test("switching requires an atomic fence while fixed mode still works", async () => {
  const options = config(new MemoryStore());
  expect(() =>
    service({ ...options, switching: { lifetimeMs: 1000, permitted: () => [live.scope] } }),
  ).toThrow("session fence required");
  const api = service(options);
  const c = await api.enter(live);
  expect(await api.current(c)).toEqual({ scope: live.scope, choices: [] });
  await expect(api.switchTo(c, preview.scope)).rejects.toThrow("fixed session");
  expect(await api.enabled(c, "beta")).toBe(false);
  await api.write(c, "fixed");
  expect(await api.list(c)).toEqual(["fixed"]);
});

test("a receiving service cannot drop the sender's session fence", async () => {
  const store = new MemoryStore(Date.now, () => true);
  const key = await config(store).keys.key();
  const keys = { key: () => key };
  const api = service({ ...config(store), keys });
  const worker = service({ ...config(new MemoryStore()), name: "worker", keys });
  const route = { issuer: "api", operation: "read", payload: "books" };
  const envelope = await api.send(await api.enter(live), {
    ...route,
    audience: "worker",
    messageId: "id",
    keyId: "key",
  });
  await expect(
    worker.receive(envelope, route, async () => {
      throw new Error("ran");
    }),
  ).rejects.toThrow("session fence required");
});

test("preview and release change visibility alone, with safe defaults and fresh authority", async () => {
  const store = new MemoryStore();
  store.create(preview);
  store.membership(preview, "staff", true);
  let released = false;
  const seen: string[] = [];
  const api = service({
    ...config(store),
    features: {
      keys: ["beta", "forced", "failure", "pending"],
      client: {
        async getBooleanValue(key, fallback, context) {
          expect(fallback).toBe(false);
          expect(context.targetingKey).toBe("staff");
          expect(context).not.toHaveProperty("sessionId");
          seen.push(key);
          if (key === "failure") throw new Error("offline");
          if (key === "pending") store.membership(preview, "staff", false);
          return key !== "beta" || released || context.kind === "uat";
        },
      },
    },
  });
  const c = await api.enter(preview);
  const production = await api.enter(live);
  await api.write(c, "synthetic");
  await api.write(production, "public");
  expect(await api.enabled(c, "unknown")).toBe(false);
  expect(seen).toEqual([]);
  expect(await api.enabled(c, "failure")).toBe(false);
  expect(await api.enabled(c, "beta")).toBe(true);
  expect(await api.enabled(production, "beta")).toBe(false);
  expect(await api.enabled(c, "forced")).toBe(true);
  expect(c.roles).toEqual(["reader"]);
  expect((await api.delivery(c, hooks, "sink")).kind).toBe("capture");
  await expect(api.enter({ ...preview, actor: "guest" })).rejects.toThrow("membership");
  await expect(api.enabled({ ...c, scope: live.scope }, "forced")).rejects.toThrow("unverified");
  released = true;
  expect(await api.enabled(production, "beta")).toBe(true);
  expect(await api.list(production)).toEqual(["public"]);
  expect(await api.list(c)).toEqual(["synthetic"]);
  await expect(api.enabled(c, "pending")).rejects.toThrow("membership");
});

test("revocation while checking the session defeats a pending true result", async () => {
  let revoke = false;
  const store = new MemoryStore(Date.now, () => {
    if (revoke) store.membership(preview, preview.actor, false);
    return true;
  });
  store.create(preview);
  store.membership(preview, preview.actor, true);
  const api = service({
    ...config(store),
    features: {
      keys: ["beta"],
      client: {
        async getBooleanValue() {
          revoke = true;
          return true;
        },
      },
    },
  });
  await expect(api.enabled(await api.enter(preview), "beta")).rejects.toThrow("membership");
});
