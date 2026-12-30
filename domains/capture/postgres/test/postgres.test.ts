import { expect, test } from "vitest";
import { storeContract } from "@slashsuite/smokeslash-capture/store-contract";
import type { Target } from "@slashsuite/smokeslash-capture";
import { postgresRuntime } from "@slashsuite/smokeslash-workspaces-postgres";
import { sql } from "drizzle-orm";
import { installCaptureTable, postgresCaptureStore } from "../src/index.ts";
import {
  app,
  cleaner,
  cleanup,
  db,
  owner,
  connect,
  captures,
  create,
  fault,
  issue,
  open,
  request,
  target,
} from "./fixture.ts";

storeContract(open);
const now = () => 1;

test("installer refuses reversed, shared or malformed roles", async () => {
  await expect(installCaptureTable(owner, cleaner, app)).rejects.toThrow("invalid capture roles");
  await expect(installCaptureTable(owner, app, app)).rejects.toThrow("invalid capture roles");
  await expect(installCaptureTable(owner, app, cleaner + '";')).rejects.toThrow("invalid role");
});

test("reconnect preserves append order independent of IDs, timestamps and expiry", async () => {
  const { store, c } = await open();
  const write = (id: string, at: number, expiresAt: number) =>
    store.transact(c, c.expires, () => ({ ...fault, id, at, expiresAt }));
  await write("z", 3, 20);
  await write("b", 2, 1);
  await write("a", 1, 10);
  const fresh = connect();
  try {
    const next = captures(fresh);
    expect((await next.read(c)).map((e) => e.id)).toEqual(["z", "a"]);
    expect(await next.remove(target, 1)).toEqual({ deleted: 1, done: false });
    expect((await next.read(c)).map((e) => e.id)).toEqual(["a"]);
    expect(await next.remove(target, 2)).toEqual({ deleted: 2, done: true });
    expect(await next.remove(target, 2)).toEqual({ deleted: 0, done: true });
  } finally {
    await fresh.$client.close();
  }
});

test("all five dimensions constrain RLS, history and privileged removal", async () => {
  const smoke = { kind: "smoke", workspaceId: "review", runId: "first" } as const;
  const targets: Target[] = [
    target,
    { ...target, application: "other" },
    { ...target, tenant: "east" },
    { ...target, scope: { ...target.scope, workspaceId: "other" } },
    { ...target, scope: smoke },
    { ...target, scope: { ...smoke, runId: "second" } },
  ];

  const runtime = postgresRuntime({ db, now });
  const store = captures();
  const contexts = await Promise.all(
    targets.map(async (t, i) => {
      await create(t, now);
      const c = await issue(runtime, now, { ...request, ...t });
      await store.transact(c, c.expires, (entries) => ({ ...fault, id: i + "-" + entries.length }));
      return c;
    }),
  );
  await Promise.all(
    contexts.map(async (c, i) => {
      const rows = await runtime.withScope(c, (tx) =>
        tx.execute(sql`select payload->>'id' as id from smokeslash_capture`),
      );
      expect([...rows]).toMatchObject([{ id: i + "-0" }]);
    }),
  );
  expect(await store.remove(target, 10)).toEqual({ deleted: 1, done: true });
  await Promise.all(
    contexts.map(async (c, i) => {
      expect((await store.read(c)).map((e) => e.id)).toEqual(i ? [i + "-0"] : []);
    }),
  );
});

test("live, malformed identifiers and invalid limits fail before access", async () => {
  const { store, c } = await open();
  const live = await issue(postgresRuntime({ db, now: () => 1 }), () => 1, {
    ...request,
    scope: { kind: "live" },
  });
  await expect(store.read(live)).rejects.toThrow("workspace required");
  await expect(store.transact(live, live.expires, () => fault)).rejects.toThrow(
    "workspace required",
  );
  const invalid = Object.defineProperty({ ...target }, "scope", { value: live.scope });
  await expect(store.remove(invalid, 1)).rejects.toThrow("workspace required");
  await Promise.all(
    ["", " ", "a\0b", "\ud800"].map(async (bad) => {
      await expect(store.remove({ ...target, tenant: bad }, 1)).rejects.toThrow("invalid id");
      await expect(store.read({ ...c, application: bad })).rejects.toThrow("invalid id");
      await expect(
        store.remove({ ...target, scope: { ...target.scope, workspaceId: bad } }, 1),
      ).rejects.toThrow("invalid id");
      await expect(
        store.remove({ ...target, scope: { ...target.scope, kind: "smoke", runId: bad } }, 1),
      ).rejects.toThrow("invalid id");
    }),
  );
  await Promise.all(
    [0, -1, 0.5, Number.NaN, Infinity, 2 ** 53].map(async (limit) => {
      await expect(store.remove(target, limit)).rejects.toThrow("invalid limit");
      await expect(store.purge(limit)).rejects.toThrow("invalid limit");
    }),
  );
});

test("database time hides expired rows from decisions before bounded purge", async () => {
  const { c } = await open(Date.now);
  const store = postgresCaptureStore({ runtime: postgresRuntime({ db }), cleanup });
  await store.transact(c, c.expires, () => fault);
  const fresh = { ...fault, expiresAt: c.expires };
  await store.transact(c, c.expires, (entries) => ({ ...fresh, id: String(entries.length) }));
  expect(await store.purge(1)).toBe(1);
  expect(await store.read(c)).toEqual([{ ...fresh, id: "0" }]);
  expect(await store.purge(Number.MAX_SAFE_INTEGER)).toBe(0);
});

test("runtime is limited to scoped reads and appends, including after reuse", async () => {
  const { store, c } = await open();
  await store.transact(c, c.expires, () => fault);
  const client = db.$client;
  expect([
    ...(await owner<
      Record<string, boolean>[]
    >`select relrowsecurity,relforcerowsecurity from pg_class where oid='smokeslash_capture'::regclass`),
  ]).toMatchObject([{ relrowsecurity: true, relforcerowsecurity: true }]);
  expect(
    await client`select from pg_roles where rolname=current_user and not rolbypassrls and not rolsuper`,
  ).toHaveLength(1);
  await expect(
    client`insert into smokeslash_capture(tenant,payload,expires_at) values ('other','{}',1)`,
  ).rejects.toThrow(/permission denied/);
  expect(await client`select * from smokeslash_capture`).toHaveLength(0);
  await expect(
    client`insert into smokeslash_capture(expires_at,payload) values(1,'{}')`,
  ).rejects.toThrow(/row-level security/);
  await expect(client`update smokeslash_capture set expires_at=1`).rejects.toThrow(
    /permission denied/,
  );
  await expect(client`delete from smokeslash_capture`).rejects.toThrow(/permission denied/);
  await expect(client`truncate smokeslash_capture`).rejects.toThrow(/permission denied/);
  await expect(client.unsafe("set role " + cleaner)).rejects.toThrow(/permission denied/);
  await expect(owner`insert into smokeslash_capture(application,tenant,scope_kind,workspace_id,run_id,expires_at,payload)
    values ('app','','live','','',1,'{}')`).rejects.toThrow(/check constraint/);
});

test("cleanup bypasses RLS for metadata only and cannot assume the application role", async () => {
  const { store, c } = await open();
  await store.transact(c, c.expires, () => fault);
  const client = cleanup.$client;
  expect(
    await client`select application,tenant,scope_kind,workspace_id,run_id,position,expires_at from smokeslash_capture`,
  ).toHaveLength(1);
  expect([
    ...(await client<
      Record<string, boolean>[]
    >`select rolsuper,rolinherit,rolbypassrls from pg_roles where rolname=current_user`),
  ]).toMatchObject([{ rolsuper: false, rolinherit: false, rolbypassrls: true }]);
  await Promise.all(
    [
      "select payload from smokeslash_capture",
      "select * from smokeslash_workspace",
      "select * from smokeslash_member",
      "insert into smokeslash_capture(payload,expires_at) values('{}',1)",
      "update smokeslash_capture set expires_at=1",
      "truncate smokeslash_capture",
      "delete from smokeslash_capture returning payload",
      "set role " + app,
    ].map(async (q) => {
      await expect(client.unsafe(q)).rejects.toThrow(/permission denied/);
    }),
  );
  expect(await store.remove(target, 1)).toEqual({ deleted: 1, done: true });
});
