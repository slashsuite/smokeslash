import {
  assertIssued,
  type Context,
  type RequestContext,
  type Replacement,
  type WorkspaceStore,
} from "@slashsuite/smokeslash-workspaces";
import { sql } from "drizzle-orm";
import type { BunSQLDatabase } from "drizzle-orm/bun-sql";
import { columns } from "./policy.ts";
export { scopePolicy } from "./policy.ts";

type Tx = Parameters<Parameters<BunSQLDatabase["transaction"]>[0]>[0];
type Target = Parameters<WorkspaceStore["create"]>[0];
type RuntimeOptions = {
  db: BunSQLDatabase;
  now?: () => number;
  sessionFence?: (tx: Tx, expected: RequestContext, next?: Replacement) => Promise<boolean>;
};
type Options = RuntimeOptions & {
  admin: BunSQLDatabase;
  records: {
    insert(tx: Tx, c: Context, value: string): Promise<void>;
    select(tx: Tx, c: Context): Promise<readonly string[]>;
    remove(tx: Tx, target: Target, limit: number): Promise<{ deleted: number; done: boolean }>;
  };
};
function id(value: string) {
  if (typeof value !== "string" || !value.trim() || !value.isWellFormed() || value.includes("\0"))
    throw new Error("invalid id");
  return value;
}
function values({ application, tenant, scope }: Target | RequestContext) {
  return [
    id(application),
    tenant === undefined ? "" : id(tenant),
    scope.kind,
    scope.kind === "live" ? "" : id(scope.workspaceId),
    scope.kind === "smoke" ? id(scope.runId) : "",
  ];
}
function boundary(t: Target | RequestContext) {
  const kind = t.scope.kind;
  if (
    (kind !== "uat" && kind !== "smoke") ||
    Object.keys(t.scope).length !== (kind === "uat" ? 2 : 3)
  )
    throw new Error("workspace required");
  return JSON.stringify(values(t));
}
async function stamp(tx: Tx, t: Target | Context) {
  const args = values(t);
  await tx.execute(
    sql`select ${sql.join(
      columns.map((name, i) => sql`set_config(${"smokeslash." + name},${args[i]},true)`),
      sql`, `,
    )}`,
  );
}
class Due extends Error {
  constructor(readonly key: string) {
    super("inactive workspace");
  }
}
async function lock(tx: Tx, key: string, exclusive: boolean) {
  const [row]: Record<string, unknown>[] = await tx.execute(
    sql`select state,deadline::text from smokeslash_workspace where boundary=${key} for ${exclusive ? sql`update` : sql`share`}`,
  );
  if (!row) throw new Error("unknown workspace");
  if (typeof row.state !== "string") throw new Error("invalid workspace state");
  if (row.deadline !== null && typeof row.deadline !== "string")
    throw new Error("invalid deadline");
  return { state: row.state, deadline: row.deadline };
}
function open(state: string) {
  if (state !== "open") throw new Error("inactive workspace");
}
const isolation = { isolationLevel: "read committed" } as const;
function timing(now?: () => number) {
  const clock = () =>
    now ? sql`${now()}::bigint` : sql`extract(epoch from clock_timestamp())*1000`;
  async function checkTime(
    tx: Tx,
    key: string,
    deadline: string | null,
    { c, validUntil }: { c?: Context | undefined; validUntil?: number | undefined } = {},
  ) {
    const limit = c ? Math.min(assertIssued(c), c.expires, validUntil ?? c.expires) : null;
    const [time] = await tx.execute<{ due: boolean; late: boolean }>(
      sql`select ${clock()} >= ${deadline}::bigint as due, ${clock()} >= ${limit}::bigint as late`,
    );
    if (time?.due) throw new Due(key);
    if (time?.late) throw new Error("expired attempt");
    if (c) assertIssued(c);
  }
  return { clock, checkTime };
}
function lifecycle({ admin, now }: Options) {
  const { clock } = timing(now);
  async function manage<T>(key: string, fn: (tx: Tx, state: string) => Promise<T>) {
    const result = await admin.transaction(async (tx) => {
      const { state, deadline } = await lock(tx, key, true);
      if (state === "open" && deadline !== null) {
        const changed = await tx.execute(
          sql`update smokeslash_workspace set state='expired',generation=generation+1 where boundary=${key} and deadline<=${clock()} returning state`,
        );
        if (changed.length) return { expired: true as const };
      }

      return { expired: false as const, value: await fn(tx, state) };
    }, isolation);
    if (result.expired)
      return admin.transaction(async (tx) => fn(tx, (await lock(tx, key, true)).state), isolation);
    return result.value;
  }
  return { clock, manage };
}
async function membership(
  tx: Tx,
  r: RequestContext,
  checkTime: ReturnType<typeof timing>["checkTime"],
) {
  let generation = 0,
    key = "";
  let deadline: string | null = null;
  if (r.scope.kind !== "live") {
    key = boundary(r);
    const row = await lock(tx, key, false);
    open(row.state);
    deadline = row.deadline;
    await checkTime(tx, key, deadline);
    const [member] = await tx.execute<{ generation: string }>(
      sql`select generation from smokeslash_member where boundary=${key} and actor=${id(r.actor)}`,
    );
    if (!member) throw new Error("membership required");
    generation = Number(member.generation);
  }
  return { generation, key, deadline };
}
function scoped(
  { db, now, sessionFence: fence }: RuntimeOptions,
  onDue?: (key: string) => Promise<void>,
) {
  const { checkTime } = timing(now);
  async function verify(tx: Tx, r: RequestContext, next?: Replacement) {
    if (!fence || !Object.is(await fence(tx, r, next), true)) throw new Error("stale session");
  }
  async function checked<T>(
    r: RequestContext,
    fn: (tx: Tx, generation: number, check: () => Promise<void>) => Promise<T>,
    c?: Context,
    until?: number,
  ) {
    try {
      return await db.transaction(async (tx) => {
        if (c) {
          assertIssued(c);
          if (c.sessionBound && !fence) throw new Error("session fence required");
          await stamp(tx, c);
        }
        const { generation, key, deadline } = await membership(tx, r, checkTime);
        if (c && generation !== c.generation) throw new Error("generation changed");
        const check = () => checkTime(tx, key, deadline, { c, validUntil: until });
        return fn(tx, generation, check);
      }, isolation);
    } catch (e) {
      if (e instanceof Due) await onDue?.(e.key);
      throw e;
    }
  }
  function withScope<T>(c: Context, fn: (tx: Tx) => Promise<T>, until = c.expires) {
    return checked(
      c,
      async (tx, _generation, check) => {
        await check();
        const result = await fn(tx);
        // Lock the session after speculative work. A concurrent replacement
        // that committed first must roll this transaction back.
        if (fence) await verify(tx, c);
        await check();
        return result;
      },
      c,
      until,
    );
  }
  const sessions = fence && {
    current: (r: RequestContext) =>
      checked(r, async (tx, generation, check) => {
        await verify(tx, r);
        await check();
        return generation;
      }),
    replace: (c: Context, next: Replacement) =>
      checked(
        c,
        async (tx, _generation, check) => {
          const destination = await membership(tx, next, checkTime);
          if (destination.generation !== next.generation) throw new Error("generation changed");
          await check();
          await verify(tx, c, next);
          await checkTime(tx, destination.key, destination.deadline, {
            c,
            validUntil: next.expires,
          });
          await check();
        },
        c,
      ),
  };
  const generation = (r: RequestContext) =>
    r.scope.kind === "live" ? 0 : checked(r, async (_tx, current) => current);
  return { generation, withScope, sessions };
}
export function postgresRuntime(options: RuntimeOptions) {
  const { generation, withScope, sessions } = scoped(options);
  return {
    generation,
    ...(sessions ? { sessions: { current: sessions.current } } : {}),
    withScope: <T>(c: Context, fn: (tx: Tx) => Promise<T>) => withScope(c, fn),
  };
}
export function postgresStore(options: Options): WorkspaceStore {
  const { admin, records } = options;
  const { clock, manage } = lifecycle(options);
  const { generation, withScope, sessions } = scoped(options, (key) => manage(key, async () => {}));
  return {
    ...(sessions ? { sessions } : {}),
    async create(t, expires) {
      const key = boundary(t);
      if (t.scope.kind === "smoke" ? !Number.isSafeInteger(expires) : expires !== undefined)
        throw new Error("invalid expiry");
      const rows = await admin.execute(
        sql`insert into smokeslash_workspace(boundary,deadline) select ${key},${expires ?? null}::bigint where ${expires ?? null}::bigint is null or ${expires ?? null}::bigint > ${clock()} on conflict do nothing returning boundary`,
      );
      if (!rows.length) throw new Error("duplicate workspace or invalid expiry");
    },
    async membership(t, actor, grant) {
      const key = boundary(t);
      await manage(key, async (tx, state) => {
        open(state);
        id(actor);
        if (!grant) {
          await tx.execute(
            sql`delete from smokeslash_member where boundary=${key} and actor=${actor}`,
          );
          return;
        }
        await tx.execute(sql`with next as (update smokeslash_workspace set generation=generation+1 where boundary=${key} and not exists(select from smokeslash_member where boundary=${key} and actor=${actor}) returning generation)
 insert into smokeslash_member select ${key},${actor},generation from next`);
      });
    },
    async close(t) {
      const key = boundary(t);
      await manage(key, async (tx, state) => {
        open(state);
        await tx.execute(
          sql`update smokeslash_workspace set state='closed',generation=generation+1 where boundary=${key}`,
        );
      });
    },
    async expire(t) {
      await manage(boundary(t), async (_tx, state) => {
        if (state !== "expired") throw new Error("expiry not due");
      });
    },
    generation,
    write: (c, value, until) => withScope(c, (tx) => records.insert(tx, c, value), until),
    list: (c) => withScope(c, (tx) => records.select(tx, c)),
    async cleanup(t, limit) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
        throw new Error("invalid batch");
      const target = Object.freeze({ ...t, scope: Object.freeze({ ...t.scope }) });
      const key = boundary(target);
      return manage(key, async (tx, state) => {
        if (state === "open") throw new Error("still open");
        await stamp(tx, target);
        const result = await records.remove(tx, target, limit);
        if (result.done) {
          await tx.execute(sql`delete from smokeslash_member where boundary=${key}`);
          await tx.execute(
            sql`update smokeslash_workspace set state='cleaned' where boundary=${key}`,
          );
        }
        return result;
      });
    },
  };
}
