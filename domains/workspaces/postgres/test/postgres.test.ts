import { testSessions } from "./sessions.ts";
import { SQL } from "bun";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { MemoryStore, service, type Context } from "@slashsuite/smokeslash-workspaces";
import { storeContract } from "@slashsuite/smokeslash-workspaces/store-contract";
import { postgresStore, scopePolicy } from "../src/index.ts";

const url = process.env.SMOKESLASH_TEST_DATABASE_URL;
if (!url) throw new Error("SMOKESLASH_TEST_DATABASE_URL is required");
const root = new SQL(url);
const name = "test_" + crypto.randomUUID().replaceAll("-", "");
const app = name + "_app",
  manager = name + "_admin",
  unsafe = name + "_unsafe";
const password = crypto.randomUUID();
const address = new URL(url);
address.pathname = "/" + name;
const owner = new SQL(address.href);
function connect(role: string, max = 4) {
  const uri = new URL(address);
  uri.username = role;
  uri.password = password;
  return drizzle(new SQL(uri.href, { max }));
}
const admin = connect(manager),
  pool = connect(app),
  single = connect(app, 1),
  bypass = connect(unsafe);
beforeAll(async () => {
  await root.unsafe(`create database ${name}`);
  await Promise.all(
    [app, manager, unsafe].map(async (role) => {
      await root.unsafe(
        `create role ${role} login password '${password}' ${role === unsafe ? "bypassrls" : "nobypassrls"}`,
      );
    }),
  );
  await owner.unsafe(await Bun.file(import.meta.dirname + "/../lifecycle.sql").text()).simple();
  await owner
    .unsafe(`
 create table notes(id bigint generated always as identity, body text not null, application text, tenant text, scope_kind text, workspace_id text, run_id text);
 create policy legacy on notes using(true) with check(true);
 ${scopePolicy("notes")}
 grant select on smokeslash_workspace,smokeslash_member to ${app};
 grant update(lock_token) on smokeslash_workspace to ${app};
 grant select,insert,update on smokeslash_workspace to ${manager};
 grant select,insert,delete on smokeslash_member to ${manager};
 grant select,insert,update,delete on notes to ${app};
 grant select,delete on notes to ${manager};
 grant select on notes to ${unsafe};
 `)
    .simple();
});
afterAll(async () => {
  await Promise.all(
    [owner, ...[admin, pool, single, bypass].map((d) => d.$client)].map((client) => client.close()),
  );
  await root.unsafe(`drop database if exists ${name} with (force)`);
  await root.unsafe(`drop role if exists ${app},${manager},${unsafe}`);
  await root.close();
});
beforeEach(async () => {
  await owner`truncate notes,smokeslash_workspace,smokeslash_member`;
});
type Records = Parameters<typeof postgresStore>[0]["records"];
const records: Records = {
  async insert(tx, _c, value) {
    await tx.execute(sql`insert into notes(body) values (${value})`);
  },
  async select(tx) {
    const rows = await tx.execute<{ body: string }>(sql`select body from notes order by id`);
    return rows.map((r) => String(r.body));
  },
  async remove(tx, _t, limit) {
    const rows = await tx.execute(
      sql`delete from notes where id in (select id from notes limit ${limit}) returning id`,
    );
    const left = await tx.execute(sql`select from notes limit 1`);
    return { deleted: rows.length, done: !left.length };
  },
};
storeContract(async (now) => postgresStore({ db: pool, admin, records, now }));

const request = {
  application: "books",
  tenant: "east",
  actor: "amy",
  requestId: "req",
  sessionId: "session",
};
const uat = { ...request, scope: { kind: "uat", workspaceId: "a" } } as const;
const smoke = { ...request, scope: { kind: "smoke", workspaceId: "a", runId: "b" } } as const;
const live = { ...request, scope: { kind: "live" } } as const;
function makeService(store: ReturnType<typeof postgresStore>, now: () => number) {
  return service({
    application: "books",
    name: "api",
    now,
    store,
    replay: new MemoryStore(),
    identity: { authorize: () => [] },
    keys: { key: async () => Promise.reject(new Error("unused")) },
  });
}
async function fixture(db = pool, callbacks = records) {
  const store = postgresStore({ db, admin, records: callbacks });
  const api = makeService(store, Date.now);
  await store.create(uat);
  await store.create(smoke, Date.now() + 60000);
  await Promise.all([uat, smoke].map(async (t) => store.membership(t, t.actor, true)));
  const west = { ...live, tenant: "west" };
  const contexts = await Promise.all([live, west, uat, smoke].map(api.enter));
  return { api, store, contexts, c: await api.enter(uat) };
}
function isolated(rows: readonly string[], expected: string) {
  expect(rows).toEqual([expected]);
}
for (const db of [single, pool]) {
  test(
    "scope survives interleaving and rollback on " + (db === single ? "one connection" : "a pool"),
    async () => {
      const { store, contexts, c } = await fixture(db, {
        ...records,
        async insert(tx, ctx, value) {
          await records.insert(tx, ctx, value);
          if (value === "rollback") throw new Error(value);
        },
        async select(tx, ctx) {
          const rows = await tx.execute<{ body: string }>(
            sql`select a.body from notes a cross join notes b`,
          );
          const exported = await tx.execute<{ data: string[] }>(
            sql`select json_agg(body) as data from notes`,
          );
          expect(exported[0]?.data).toEqual(await records.select(tx, ctx));
          return rows.map((r) => String(r.body));
        },
      });
      const write = (ctx: Context, value: string) => store.write(ctx, value, ctx.expires);
      await Promise.all([
        ...contexts.map((ctx, i) => write(ctx, String(i))),
        expect(write(c, "rollback")).rejects.toThrow("rollback"),
      ]);
      await Promise.all(contexts.map(async (ctx, i) => isolated(await store.list(ctx), String(i))));
      expect(await db.$client`select * from notes`).toHaveLength(0);
      await expect(db.$client`insert into notes(body) values ('missing')`).rejects.toThrow(
        /row-level security/,
      );
      expect(await db.$client`update notes set body='bad' returning id`).toHaveLength(0);
      expect(await db.$client`delete from notes returning id`).toHaveLength(0);
      const leaked = await bypass.transaction((tx) => records.select(tx, c));
      expect(leaked).toHaveLength(4);
      expect(() => isolated(leaked, "2")).toThrow(/expected/);
    },
  );
}
test("unfiltered mutations and reassignment obey the boundary", async () => {
  const changed: string[][] = [];
  const { store, contexts } = await fixture(pool, {
    ...records,
    async insert(tx, c, value) {
      if (value === "move") await tx.execute(sql`update notes set tenant='other'`);
      else if (value === "forge")
        await tx.execute(sql`insert into notes(body,tenant) values ('bad','other')`);
      else if (value === "update" || value === "delete") {
        const rows = await tx.execute<{ body: string }>(
          value === "update"
            ? sql`update notes set body=body||'!' returning body`
            : sql`delete from notes returning body`,
        );
        changed.push(rows.map((r) => String(r.body)));
      } else await records.insert(tx, c, value);
    },
  });
  await Promise.all(
    contexts.map(async (c) => {
      const write = (value: string) => store.write(c, value, c.expires);
      await write(c.tenant + c.scope.kind);
      await expect(write("move")).rejects.toThrow("Failed query");
      await expect(write("forge")).rejects.toThrow("Failed query");
      await write("update");
      await write("delete");
    }),
  );
  const expected = contexts.flatMap((c) => [
    [c.tenant + c.scope.kind + "!"],
    [c.tenant + c.scope.kind + "!"],
  ]);
  expect(changed.toSorted((a, b) => a.join().localeCompare(b.join()))).toEqual(
    expected.toSorted((a, b) => a.join().localeCompare(b.join())),
  );
});
test("application cannot grant access or reopen", async () => {
  await fixture();
  await expect(pool.$client`update smokeslash_workspace set state='open'`).rejects.toThrow(
    /permission denied/,
  );
  await expect(
    pool.$client`insert into smokeslash_member select boundary,'other',1 from smokeslash_workspace`,
  ).rejects.toThrow(/permission denied/);
});
test("close waits for the writer and fences later work", async () => {
  const entered = Promise.withResolvers<void>(),
    resume = Promise.withResolvers<void>();
  const { store, c } = await fixture(pool, {
    ...records,
    async insert(tx, ctx, value) {
      entered.resolve();
      await resume.promise;
      await records.insert(tx, ctx, value);
    },
  });
  const writing = store.write(c, "first", c.expires);
  let closing;
  try {
    await Promise.race([entered.promise, writing]);
    closing = store.close(uat);
    await blocked(manager);
  } finally {
    resume.resolve();
  }

  await Promise.all([writing, closing]);
  await expect(store.write(c, "late", c.expires)).rejects.toThrow("inactive");
  expect(await store.cleanup(uat, 1)).toEqual({ deleted: 1, done: true });
  await expect(store.create(uat)).rejects.toThrow("duplicate");
});
test("copied and stale contexts fail at persistence", async () => {
  const { store, c } = await fixture();
  await expect(store.list({ ...c })).rejects.toThrow("unverified");
  await store.membership(uat, c.actor, false);
  await store.membership(uat, c.actor, true);
  await expect(store.list(c)).rejects.toThrow("generation");
});
test("expiry during a callback rolls back live and smoke writes and persists lazy expiry", async () => {
  let time = 1000;
  const now = () => time;
  const store = postgresStore({
    db: single,
    admin,
    now,
    records: {
      ...records,
      async insert(tx, c, value) {
        await records.insert(tx, c, value);
        time += 100;
      },
      async select(tx, c) {
        time += 300000;
        return records.select(tx, c);
      },
    },
  });
  const api = makeService(store, now);
  const c = await api.enter(live);
  await expect(store.write(c, "late", time + 100)).rejects.toThrow("expired attempt");
  await store.create(smoke, time + 100);
  await store.membership(smoke, smoke.actor, true);
  const s = await api.enter(smoke);
  await expect(store.write(s, "late", s.expires)).rejects.toThrow("inactive");
  const [row] = await owner<{ state: string }[]>`select state from smokeslash_workspace`;
  expect(row?.state).toBe("expired");
  expect(await owner`select * from notes`).toHaveLength(0);
  await expect(store.list(c)).rejects.toThrow("expired attempt");
});
async function blocked(role: string) {
  await expect
    .poll(async () => {
      const waiting = await owner<
        { pid: number }[]
      >`select pid from pg_stat_activity where usename=${role} and cardinality(pg_blocking_pids(pid))>0`;
      return waiting.length;
    })
    .toBe(1);
}
test("a waiting writer sees revocation even with a repeatable read default", async () => {
  const { store, c } = await fixture(single);
  await single.$client`set default_transaction_isolation='repeatable read'`;
  try {
    let writing: Promise<void> | undefined;
    await admin.transaction(async (tx) => {
      await tx.execute(sql`select boundary from smokeslash_workspace for update`);
      await tx.execute(sql`delete from smokeslash_member`);
      writing = Promise.resolve(store.write(c, "late", c.expires));
      await blocked(app);
    });
    await expect(writing).rejects.toThrow("membership");
  } finally {
    await single.$client`reset default_transaction_isolation`;
  }
});
test("rejects tenant ids that cannot round-trip through PostgreSQL text", async () => {
  const { api } = await fixture();
  const a = await api.enter({ ...live, tenant: "\ud800" });
  const b = await api.enter({ ...live, tenant: "\ud801" });
  await expect(api.write(a, "private")).rejects.toThrow("invalid id");
  await expect(api.list(b)).rejects.toThrow("invalid id");
});

testSessions(owner, app, { db: pool, admin, records });
