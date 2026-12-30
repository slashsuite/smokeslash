import { sql } from "drizzle-orm";
import { expect, test } from "vitest";
import { postgresRuntime } from "@slashsuite/smokeslash-workspaces-postgres";
import { postgresCaptureStore } from "../src/index.ts";
import {
  app,
  blocked,
  captures,
  cleaner,
  cleanup,
  create,
  db,
  fault,
  issue,
  open,
  other,
  owner,
  ownerRole,
  pauseAppend,
  request,
  target,
} from "./fixture.ts";

const now = () => 1;
test("a shorter deadline crossing the partition lock rolls back the second pool", async () => {
  let time = 1;
  const clock = () => time;
  const { store, c } = await open(clock);
  const first = pauseAppend(clock);
  const writing = first.store.transact(c, c.expires, () => fault);
  let second;
  try {
    await Promise.race([first.entered, writing]);
    second = captures(other, clock).transact(c, 2, () => ({ ...fault, id: "late" }));
    await blocked(app, "advisory");
    time = 2;
  } finally {
    first.resume();
  }
  await Promise.all([writing, expect(second).rejects.toThrow("expired attempt")]);
  expect(await store.read(c)).toEqual([fault]);
});

test("removal waits for a speculative first append in the same partition", async () => {
  const { c, store } = await open();
  const first = pauseAppend(now);
  const writing = first.store.transact(c, c.expires, () => fault);
  let removal;
  try {
    await Promise.race([first.entered, writing]);
    removal = store.remove(target, 1);
    await blocked(cleaner, "advisory");
  } finally {
    first.resume();
  }
  await writing;
  expect(await removal).toEqual({ deleted: 1, done: true });
  expect(await store.read(c)).toEqual([]);
});

test("concurrent purges count actual bounded deletes across unstamped partitions", async () => {
  const { store, c } = await open();
  const t = { ...target, tenant: "west" };
  await create(t, now);
  const west = await issue(postgresRuntime({ db, now }), now, { ...request, ...t });
  await Promise.all(
    [c, c, west, west, west].map((ctx) =>
      store.transact(ctx, ctx.expires, () => ({ ...fault, expiresAt: 1 })),
    ),
  );
  await store.transact(c, c.expires, () => fault);
  const batches: Promise<number>[] = [];
  await owner.begin(async (tx) => {
    await tx`select position from smokeslash_capture where expires_at=1 for update`;
    batches.push(store.purge(2));
    await blocked(cleaner, "transactionid");
    batches.push(store.purge(2));
    await blocked(cleaner, "advisory");
  });
  const counts = await Promise.all([...batches, store.purge(2)]);
  expect(counts.toSorted((a, b) => a - b)).toEqual([1, 2, 2]);
  expect(await owner`select position from smokeslash_capture`).toHaveLength(1);
  expect(await store.read(c)).toEqual([fault]);
});

test("prior revocation rejects and later revocation waits for the workspace lock", async () => {
  const { c, store, revoke } = await open();
  const first = pauseAppend(now);
  const writing = first.store.transact(c, c.expires, () => fault);
  let revoking;
  try {
    await Promise.race([first.entered, writing]);
    revoking = revoke();
    await blocked(ownerRole, "transactionid");
  } finally {
    first.resume();
  }
  await Promise.all([writing, revoking]);
  await expect(store.transact(c, c.expires, () => fault)).rejects.toThrow("membership");
  await expect(store.read(c)).rejects.toThrow("membership");
  expect(await owner`select position from smokeslash_capture`).toHaveLength(1);
});

test("replacement of the host session after speculative insert rolls back the append", async () => {
  await create(target, now);
  await owner`insert into host_session values (${request.sessionId})`;
  const runtime = postgresRuntime({
    db,
    now,
    async sessionFence(tx, expected) {
      const speculative = await tx.execute(sql`select position from smokeslash_capture`);
      if (speculative.length) await owner`update host_session set credential='replacement'`;
      const rows = await tx.execute(
        sql`select credential from host_session where credential=${expected.sessionId} for update`,
      );
      return rows.length === 1;
    },
  });
  const store = postgresCaptureStore({ runtime, cleanup, now });
  const c = await issue(runtime, now, request);
  await expect(captures(other).transact(c, c.expires, () => fault)).rejects.toThrow(
    "session fence required",
  );
  await expect(store.transact(c, c.expires, () => fault)).rejects.toThrow("stale session");
  expect(await owner`select position from smokeslash_capture`).toHaveLength(0);
  expect(await owner`select from host_session where credential='replacement'`).toHaveLength(1);
});

test("an exception releases the lock without changing the log", async () => {
  const { c, store } = await open();
  await expect(
    store.transact(c, c.expires, () => {
      throw new Error("decision failed");
    }),
  ).rejects.toThrow("decision failed");
  await captures(other).transact(c, c.expires, (entries) => ({
    ...fault,
    id: String(entries.length),
  }));
  expect(await store.read(c)).toEqual([{ ...fault, id: "0" }]);
});
