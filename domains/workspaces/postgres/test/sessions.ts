import { beforeAll, describe, expect, test } from "vitest";
import type { SQL } from "bun";
import { pgTable, text } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { contextIssuer, type Context } from "@slashsuite/smokeslash-workspaces";
import { sessionContract } from "@slashsuite/smokeslash-workspaces/store-contract";
import { postgresRuntime, postgresStore } from "../src/index.ts";
const principal = (r: Pick<Context, "application" | "tenant" | "actor">) =>
  JSON.stringify([r.application, r.tenant, r.actor]);
type Options = Parameters<typeof postgresStore>[0];
function fence(now: () => number): NonNullable<Options["sessionFence"]> {
  return async (tx, expected, next) => {
    const [row] = await tx.execute<{ expires: string }>(sql`
        select expires from host_sessions where credential=${expected.sessionId}
        and principal=${principal(expected)} and scope=${JSON.stringify(expected.scope)}
        for update`);
    if (!row || Number(row.expires) <= now()) return false;
    if (next) {
      if (principal(next) !== principal(expected) || next.scope.kind === "smoke") return false;
      const changed = await tx.execute(sql`update host_sessions
          set credential=${next.sessionId},scope=${JSON.stringify(next.scope)},expires=${next.expires}
          where credential=${expected.sessionId} returning slot`);
      return changed.length === 1;
    }
    return true;
  };
}
export function testSessions(
  owner: SQL,
  app: string,
  { db: pool, admin, records }: Parameters<typeof postgresStore>[0],
) {
  describe("host sessions", () => {
    beforeAll(async () => {
      await owner
        .unsafe(` create table host_sessions(slot int primary key, credential text unique, principal text, scope text, expires bigint);
 grant select,update on host_sessions to ${app};
`)
        .simple();
    });
    test("runtime refuses a missing fence and rolls back when the session changes during work", async () => {
      const now = Date.now;
      const store = postgresRuntime({ db: pool, now, sessionFence: fence(now) });
      const api = contextIssuer({
        application: live.application,
        identity: { authorize: () => [] },
        store,
        now,
      });
      await owner`delete from host_sessions`;
      await expect(api.enter(live)).rejects.toThrow("stale session");
      await owner`insert into host_sessions values (0,${live.sessionId},${principal(live)},${JSON.stringify(live.scope)},${now() + 60000})`;
      const c = await api.enter(live);
      const fixed = postgresRuntime({ db: pool, now });
      await expect(fixed.withScope(c, unexpected)).rejects.toThrow("session fence required");
      await expect(
        store.withScope(c, async (tx) => {
          await tx.insert(notes).values({ body: "stale" });
          await owner`update host_sessions set credential='new' where slot=0`;
        }),
      ).rejects.toThrow("stale session");
      const truthy = postgresRuntime({
        db: pool,
        now,
        sessionFence: async (tx) => {
          const [row] = await tx.select({ ok: sql<boolean>`1` }).from(notes);
          expect(row?.ok).toBe(1);
          return row?.ok ?? false;
        },
      });
      await expect(
        truthy.withScope(c, (tx) => tx.insert(notes).values({ body: "truthy" })),
      ).rejects.toThrow("stale session");
      expect(await owner`select * from notes`).toHaveLength(0);
    });
    sessionContract(async (now, requests, pause) => {
      await owner`delete from host_sessions`;
      await Promise.all(
        requests.map(async (r, i) => {
          await owner`insert into host_sessions values (${i},${r.sessionId},${principal(r)},${JSON.stringify(r.scope)},100000)`;
        }),
      );
      const store = postgresStore({
        db: pool,
        admin,
        now,
        records: {
          ...records,
          async insert(tx, c, value) {
            await records.insert(tx, c, value);
            if (value === "paused") await pause();
          },
        },
        sessionFence: fence(now),
      });
      return {
        store,
        fixed: postgresStore({ db: pool, admin, records, now }),
        async recover() {
          const [row] = await owner<
            { credential: string; scope: string }[]
          >`select credential,scope from host_sessions where slot=0`;
          const [original] = requests;
          if (
            !row ||
            !original ||
            row.scope !== JSON.stringify({ kind: "uat", workspaceId: "review" })
          )
            throw new Error("unknown session");
          return {
            ...original,
            sessionId: row.credential,
            scope: { kind: "uat", workspaceId: "review" },
          };
        },
      };
    });
  });
}

const request = {
  application: "books",
  tenant: "east",
  actor: "amy",
  requestId: "req",
  sessionId: "session",
};
export const uat = { ...request, scope: { kind: "uat", workspaceId: "a" } } as const;
export const smoke = {
  ...request,
  scope: { kind: "smoke", workspaceId: "a", runId: "b" },
} as const;
export const live = { ...request, scope: { kind: "live" } } as const;
const notes = pgTable("notes", { body: text().notNull() });
async function unexpected() {
  throw new Error("unexpected callback");
}
export function testRuntime(owner: SQL, options: Options, single: Options["db"], app: string) {
  const { db: pool, admin, records } = options;
  const lifecycle = postgresStore(options);
  async function grant(target: Parameters<typeof lifecycle.create>[0] & { actor: string }) {
    await lifecycle.create(target, target.scope.kind === "smoke" ? Date.now() + 60000 : undefined);
    await lifecycle.membership(target, target.actor, true);
  }
  function runtime(db = pool, now = Date.now) {
    const store = postgresRuntime({ db, now });
    const issuer = contextIssuer({
      application: request.application,
      identity: {
        authorize: (r) => (r.actor === request.actor ? ["write", "read", "read"] : null),
      },
      now,
      store,
    });
    return { ...issuer, ...store };
  }
  test("runtime isolates concurrent typed reads and writes by scope and tenant", async () => {
    await grant(uat);
    const api = runtime();
    const other = { ...smoke, scope: { ...smoke.scope, runId: "other" } } as const;
    await Promise.all([grant(smoke), grant(other)]);
    const contexts = await Promise.all(
      [live, { ...live, tenant: "west" }, uat, smoke, other].map(api.enter),
    );
    await Promise.all(
      contexts.map((c, i) =>
        api.withScope(c, async (tx) => {
          await tx.insert(notes).values({ body: String(i) });
          const rows: { body: string }[] = await tx.select().from(notes);
          expect(rows).toEqual([{ body: String(i) }]);
        }),
      ),
    );
    await Promise.all(
      contexts.map(async (c, i) => {
        const result = await api.withScope(c, (tx) =>
          tx
            .update(notes)
            .set({ body: sql`body || '!'` })
            .returning(),
        );
        expect(result).toEqual([{ body: i + "!" }]);
      }),
    );
  });
  test("runtime clears scope on the same connection after commit and rollback", async () => {
    const api = runtime(single);
    const c = await api.enter(live);
    const connection = () => single.execute(sql`select pg_backend_pid() as pid`);
    const initial = await connection();
    const write = (body: string) =>
      api.withScope(c, async (tx) => {
        await tx.insert(notes).values({ body });
        if (body === "rollback") throw new Error(body);
        return tx.select().from(notes);
      });
    const result: { body: string }[] = await write("commit");
    expect(result).toEqual([{ body: "commit" }]);
    expect(await connection()).toEqual(initial);
    expect(await single.select().from(notes)).toEqual([]);
    await expect(write("rollback")).rejects.toThrow("rollback");
    expect(await connection()).toEqual(initial);
    expect(await single.select().from(notes)).toEqual([]);
    expect(await api.withScope(c, (tx) => tx.select().from(notes))).toEqual(result);
  });
  test("runtime checks identity, issued object and current membership before work", async () => {
    await grant(uat);
    const api = runtime();
    await expect(api.enter({ ...live, actor: "unknown" })).rejects.toThrow("ended session");
    await expect(api.enter({ ...live, application: "other" })).rejects.toThrow("wrong application");
    await expect(api.enter({ ...live, scope: uat.scope, tenant: "west" })).rejects.toThrow(
      "unknown workspace",
    );
    const c = await api.enter(uat);
    expect(c.roles).toEqual(["read", "write"]);
    expect([c, c.roles, c.scope].every(Object.isFrozen)).toBe(true);
    await expect(api.withScope({ ...c }, unexpected)).rejects.toThrow("unverified");
    await lifecycle.membership(uat, c.actor, false);
    await expect(api.enter(uat)).rejects.toThrow("membership");
    await expect(api.withScope(c, unexpected)).rejects.toThrow("membership");
    await lifecycle.membership(uat, c.actor, true);
    await expect(api.withScope(c, unexpected)).rejects.toThrow("generation changed");
  });
  test("runtime rolls back at either deadline and leaves expiry to lifecycle management", async () => {
    let time = 1000;
    const now = () => time;
    const store = postgresStore({ db: single, admin, records, now });
    const api = runtime(single, now);
    await store.create(smoke, time + 100);
    await store.membership(smoke, request.actor, true);
    const c = await api.enter(smoke);
    const late = (ctx: Context, deadline: number) =>
      api.withScope(ctx, async (tx) => {
        await tx.insert(notes).values({ body: "late" });
        time = deadline;
      });
    await expect(late(c, time + 100)).rejects.toThrow("inactive");
    await expect(api.enter(smoke)).rejects.toThrow("inactive");
    await expect(api.withScope(c, unexpected)).rejects.toThrow("inactive");
    const [workspace] = await owner<{ state: string }[]>`select state from smokeslash_workspace`;
    expect(workspace).toEqual({ state: "open" });
    await store.expire(smoke);
    expect(await store.cleanup(smoke, 1)).toEqual({ deleted: 0, done: true });
    const liveContext = await api.enter(live);
    await expect(late(liveContext, liveContext.expires)).rejects.toThrow("expired attempt");
    await expect(api.withScope(liveContext, unexpected)).rejects.toThrow("expired attempt");
    expect(await owner`select * from notes`).toHaveLength(0);
  });
  test("application has no ownership or elevated role", async () => {
    const [role] = await pool.execute(sql`select rolname, rolsuper, rolbypassrls, rolcreaterole,
      exists(select from pg_class where relowner=oid_role.oid) as owns,
      exists(select from pg_auth_members where member=oid_role.oid) as inherits
    from pg_roles oid_role where rolname=current_user`);
    expect(role).toEqual({
      rolname: app,
      rolsuper: false,
      rolbypassrls: false,
      rolcreaterole: false,
      owns: false,
      inherits: false,
    });
  });
}
