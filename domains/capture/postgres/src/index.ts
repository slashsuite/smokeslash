import { isDeepStrictEqual, types } from "node:util";
import type { CaptureStore, Entry, Target } from "@slashsuite/smokeslash-capture";
import type { Context } from "@slashsuite/smokeslash-workspaces";
import type { postgresRuntime } from "@slashsuite/smokeslash-workspaces-postgres";
import { sql, type SQL } from "drizzle-orm";
import type { BunSQLDatabase } from "drizzle-orm/bun-sql";
export { installCaptureTable } from "./schema.ts";

type Tx = Parameters<Parameters<BunSQLDatabase["transaction"]>[0]>[0];
type Options = {
  runtime: Pick<ReturnType<typeof postgresRuntime>, "withScope">;
  cleanup: BunSQLDatabase;
  now?: () => number;
};

function id(value: string) {
  if (typeof value !== "string" || !value.trim() || !value.isWellFormed() || value.includes("\0"))
    throw new Error("invalid id");
  return value;
}

function partition({ application, tenant, scope }: Context | Target) {
  if (scope.kind !== "uat" && scope.kind !== "smoke") throw new Error("workspace required");
  const smoke = scope.kind === "smoke";
  if (Object.keys(scope).length !== (smoke ? 3 : 2)) throw new Error("invalid scope");
  const values = [
    id(application),
    tenant === undefined ? "" : id(tenant),
    scope.kind,
    id(scope.workspaceId),
    smoke ? id(scope.runId) : "",
  ];
  return {
    key: JSON.stringify(values),
    match: sql`(application,tenant,scope_kind,workspace_id,run_id) = (${sql.join(
      values.map((v) => sql`${v}`),
      sql`,`,
    )})`,
  };
}

async function lock(tx: Tx, key: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

// JSON.stringify silently drops properties, fills holes and calls conversion hooks.
// Only accept ordinary JSON data properties, including on frozen provider results.
function dataKeys(value: object) {
  const array = Array.isArray(value);
  const prototype: unknown = Object.getPrototypeOf(value);
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null)
    throw new Error("invalid prototype");
  const keys = Reflect.ownKeys(value);
  if (array && keys.length !== value.length + 1) throw new Error("invalid array");
  return keys;
}
function checkProperties(value: object, seen: Set<object>) {
  const array = Array.isArray(value);
  for (const [i, key] of dataKeys(value).entries()) {
    if (array && key === "length") continue;
    if (typeof key !== "string" || (array && key !== String(i))) throw new Error("invalid key");
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (!property?.enumerable || !("value" in property)) throw new Error("invalid property");
    checkJson(property.value, seen);
  }
}
function checkJson(value: unknown, seen: Set<object>) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0)) return;
  if (typeof value !== "object" || types.isProxy(value) || seen.has(value))
    throw new Error("invalid value");
  seen.add(value);
  checkProperties(value, seen);
  seen.delete(value);
}
function encode(entry: Entry) {
  try {
    checkJson(entry, new Set());
    if (!Number.isSafeInteger(entry.expiresAt)) throw new Error("invalid expiry");
    // A Map or Set can masquerade as a plain object by shedding its prototype.
    // Structured cloning preserves those internal types independently of the prototype.
    const payload = JSON.stringify(entry);
    if (!isDeepStrictEqual(structuredClone(entry), JSON.parse(payload)))
      throw new Error("lossy conversion");
    return payload;
  } catch {
    throw new Error("capture requires lossless JSON and integer expiry");
  }
}

async function append(tx: Tx, entry: Entry) {
  // Bind text first. Bun serializes a string bound directly to json a second time.
  const payload = encode(entry);
  try {
    await tx.execute(sql`insert into public.smokeslash_capture(expires_at,payload)
      values (${entry.expiresAt},${payload}::text::json)`);
  } catch {
    // Drizzle query errors include bound parameters, including private links.
    throw new Error("capture append failed");
  }
}

function batch(limit: number) {
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error("invalid limit");
}
async function discard(tx: Tx, filter: () => SQL, limit: number) {
  // Cleanup has no UPDATE privilege for SELECT FOR UPDATE. Serialize batches in
  // the separate two-integer advisory namespace, then take a fresh snapshot.
  await tx.execute(sql`select pg_advisory_xact_lock(1397574483, 1)`);
  const [row] = await tx.execute<{ count: string }>(sql`
    with removed as (
      delete from public.smokeslash_capture where position in (
        select position from public.smokeslash_capture where ${filter()}
        order by position limit ${limit}
      ) returning position
    ) select count(*) from removed`);
  if (!row) throw new Error("missing cleanup count");
  return Number(row.count);
}

export function postgresCaptureStore({ runtime, cleanup, now }: Options) {
  const clock = () =>
    now ? sql`${now()}::bigint` : sql`extract(epoch from clock_timestamp())*1000`;
  const isolation = { isolationLevel: "read committed" } as const;
  async function history(tx: Tx, match: SQL) {
    const rows = await tx
      .select({ payload: sql<Entry>`payload` })
      .from(sql`public.smokeslash_capture`)
      .where(sql`${match} and expires_at > ${clock()}`)
      .orderBy(sql`position`);
    return rows.map((row) => row.payload);
  }
  return {
    async read(c) {
      const { match } = partition(c);
      return runtime.withScope(c, (tx) => history(tx, match));
    },
    async transact(c, validUntil, decide) {
      const { key, match } = partition(c);
      return runtime.withScope(
        c,
        async (tx) => {
          await lock(tx, key);
          // READ COMMITTED must start the history statement after the wait.
          const entry = decide(await history(tx, match));
          await append(tx, entry);
          return entry;
        },
        validUntil,
      );
    },
    async remove(target, limit) {
      batch(limit);
      const { key, match } = partition(target);
      return cleanup.transaction(async (tx) => {
        await lock(tx, key);
        const deleted = await discard(tx, () => match, limit);
        const left = await tx.execute(
          sql`select from public.smokeslash_capture where ${match} limit 1`,
        );
        return { deleted, done: !left.length };
      }, isolation);
    },
    async purge(limit) {
      batch(limit);
      return cleanup.transaction(
        (tx) => discard(tx, () => sql`expires_at <= ${clock()}`, limit),
        isolation,
      );
    },
  } satisfies CaptureStore;
}
