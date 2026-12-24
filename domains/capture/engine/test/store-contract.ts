import { expect, it } from "vitest";
import type { Context } from "@slashsuite/smokeslash-workspaces";
import type { CaptureStore, Target, Entry } from "../src/index.ts";

type Fixture = {
  store: CaptureStore;
  c: Context;
  target: Target;
  close: () => void | Promise<void>;
  rejoin: () => void | Promise<void>;
};
export function storeContract(open: (now: () => number) => Promise<Fixture>) {
  const fault: Entry = {
    type: "fault",
    id: "fault",
    provider: "sample",
    operation: "send",
    kind: "timeout",
    at: 1,
    expiresAt: 10,
  };
  it("checks issued identity, membership generation and deadline at append", async () => {
    const { store, c, rejoin } = await open(() => 1);
    await expect(async () => store.read({ ...c })).rejects.toThrow(
      /context|attempt|workspace|generation/,
    );
    await expect(async () => store.transact(c, 1, () => fault)).rejects.toThrow(
      /context|attempt|workspace|generation/,
    );
    await rejoin();
    await expect(async () => store.transact(c, c.expires, () => fault)).rejects.toThrow(
      /context|attempt|workspace|generation/,
    );
  });
  it("serializes decisions and removes closed partitions in batches", async () => {
    const { store, c, target, close } = await open(() => 1);
    await Promise.all(
      [1, 2].map(async () =>
        store.transact(c, c.expires, (entries) => ({ ...fault, id: String(entries.length) })),
      ),
    );
    expect((await store.read(c)).map((e) => e.id)).toEqual(["0", "1"]);
    await close();
    await expect(async () => store.read(c)).rejects.toThrow(/context|attempt|workspace|generation/);
    expect(await store.remove(target, 1)).toEqual({ deleted: 1, done: false });
    expect(await store.remove(target, 1)).toEqual({ deleted: 1, done: true });
  });
  it("hides expiry before physical deletion", async () => {
    let time = 1;
    const { store, c } = await open(() => time);
    await store.transact(c, c.expires, () => fault);
    time = 10;
    expect(await store.read(c)).toEqual([]);
    expect(await store.purge(1)).toBe(1);
    expect(await store.purge(1)).toBe(0);
  });
}
