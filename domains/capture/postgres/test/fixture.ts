import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import { contextIssuer, type RequestContext } from "@slashsuite/smokeslash-workspaces";
import { postgresRuntime, postgresStore } from "@slashsuite/smokeslash-workspaces-postgres";
import type { Entry, Target } from "@slashsuite/smokeslash-capture";
import { installCaptureTable, postgresCaptureStore } from "../src/index.ts";

const url = process.env.SMOKESLASH_TEST_DATABASE_URL;
if (!url) throw new Error("SMOKESLASH_TEST_DATABASE_URL is required");
// Each suite owns a database. Reserve just one connection for its DDL and
// two for concurrent owner operations and lock observation.
const root = new SQL(url, { max: 1 });
const name = "capture_" + crypto.randomUUID().replaceAll("-", "");
export const app = name + "_app",
  cleaner = name + "_cleanup";
const password = crypto.randomUUID();
const address = new URL(url);
address.pathname = "/" + name;
export const owner = new SQL(address.href, { max: 2 });
export function connect(role = app) {
  const uri = new URL(address);
  uri.username = role;
  uri.password = password;
  return drizzle(new SQL(uri.href, { max: 4 }));
}
export const db = connect(),
  other = connect(),
  cleanup = connect(cleaner);
const admin = drizzle(owner);
beforeAll(async () => {
  await root.unsafe(`create database ${name}`);
  await root.unsafe(`create role ${app} login password '${password}' nobypassrls`);
  await root.unsafe(`create role ${cleaner} login password '${password}' noinherit bypassrls`);
  const schema = new URL("../../../workspaces/postgres/lifecycle.sql", import.meta.url);
  await owner.unsafe(await Bun.file(schema).text()).simple();
  await owner
    .unsafe(`
    grant select on smokeslash_workspace,smokeslash_member to ${app};
    grant update(lock_token) on smokeslash_workspace to ${app};
    create table host_session (credential text primary key);
    grant select,update on host_session to ${app};
  `)
    .simple();
  await installCaptureTable(owner, app, cleaner);
});
afterAll(async () => {
  await Promise.all(
    [owner, db.$client, other.$client, cleanup.$client].map((client) => client.close()),
  );
  await root.unsafe(`drop database if exists ${name} with (force)`);
  await root.unsafe(`drop role if exists ${app},${cleaner}`);
  await root.close();
});
beforeEach(async () => {
  await owner`truncate smokeslash_capture, smokeslash_member, smokeslash_workspace, host_session`;
});

export const target = {
  application: "books",
  scope: { kind: "uat", workspaceId: "review" },
} as const;
export const request = { ...target, actor: "amy", sessionId: "session", requestId: "req" };
export const fault: Entry = {
  type: "fault",
  id: "first",
  provider: "sample",
  operation: "send",
  kind: "timeout",
  at: 1,
  expiresAt: 10,
};

async function unused(): Promise<never> {
  throw new Error("unexpected record operation");
}
export function lifecycle(now: () => number) {
  return postgresStore({
    db,
    admin,
    now,
    records: { insert: unused, select: unused, remove: unused },
  });
}
export async function create(t: Target, now: () => number) {
  const spaces = lifecycle(now);
  await spaces.create(t, t.scope.kind === "smoke" ? now() + 60000 : undefined);
  await spaces.membership(t, request.actor, true);
}
export function issue(
  runtime: ReturnType<typeof postgresRuntime>,
  now: () => number,
  r: RequestContext,
) {
  return contextIssuer({
    application: r.application,
    store: runtime,
    identity: { authorize: () => [] },
    now,
  }).enter(r);
}
export function captures(pool = db, now: () => number = () => 1) {
  return postgresCaptureStore({ runtime: postgresRuntime({ db: pool, now }), cleanup, now });
}
export async function open(now = () => 1) {
  const spaces = lifecycle(now);
  await create(target, now);
  const c = await issue(postgresRuntime({ db, now }), now, request);
  const revoke = async () => spaces.membership(target, c.actor, false);
  return {
    c,
    target,
    store: captures(db, now),
    revoke,
    close: async () => spaces.close(target),
    async rejoin() {
      await revoke();
      await spaces.membership(target, c.actor, true);
    },
  };
}

export async function blocked(role: string, type: string) {
  await expect
    .poll(async () => {
      const waiting = await owner<{ pid: number }[]>`
      select pid from pg_stat_activity where datname=${name} and usename=${role}
      and wait_event_type='Lock' and wait_event=${type} and cardinality(pg_blocking_pids(pid))>0`;
      return waiting.length;
    })
    .toBe(1);
}

export const ownerRole = decodeURIComponent(address.username);
export function pauseAppend(now: () => number) {
  const entered = Promise.withResolvers<void>(),
    resume = Promise.withResolvers<void>();
  const runtime = postgresRuntime({
    db,
    now,
    async sessionFence() {
      entered.resolve();
      await resume.promise;
      return true;
    },
  });
  return {
    store: postgresCaptureStore({ runtime, cleanup, now }),
    entered: entered.promise,
    resume: resume.resolve,
  };
}
