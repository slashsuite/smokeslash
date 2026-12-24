import { assertIssued, type Context, type MemoryStore } from "@slashsuite/smokeslash-workspaces";
import type { CaptureStore, Entry, Target } from "./types.ts";

function partition({ application, tenant, scope }: Target | Context) {
  if (scope.kind === "live") throw new Error("workspace required");
  return JSON.stringify([
    application,
    tenant,
    scope.kind,
    scope.workspaceId,
    scope.kind === "smoke" ? scope.runId : null,
  ]);
}
function batch(limit: number) {
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error("invalid limit");
}

export class MemoryCaptureStore implements CaptureStore {
  readonly #rows = new Map<string, Entry[]>();
  constructor(
    private readonly workspaces: MemoryStore,
    private readonly now = Date.now,
  ) {}
  #check(c: Context, until: number) {
    if (
      !(Math.min(assertIssued(c), until, c.expires) > this.now()) ||
      this.workspaces.generation(c) !== c.generation
    )
      throw new Error("stale attempt");
    return partition(c);
  }
  read(c: Context) {
    const rows = this.#rows.get(this.#check(c, c.expires)) ?? [];
    const now = this.now();
    return structuredClone(rows.filter((row) => row.expiresAt > now));
  }
  transact(c: Context, validUntil: number, decide: (entries: readonly Entry[]) => Entry) {
    const key = this.#check(c, validUntil);
    const entry = decide(this.read(c));
    const copy = structuredClone(entry);
    this.#check(c, validUntil);
    const rows = this.#rows.get(key) ?? [];
    rows.push(copy);
    this.#rows.set(key, rows);
    return entry;
  }
  remove(target: Target, limit: number) {
    batch(limit);
    const key = partition(target);
    const rows = this.#rows.get(key) ?? [];
    const deleted = rows.splice(0, limit).length;
    if (!rows.length) this.#rows.delete(key);
    return { deleted, done: !rows.length };
  }
  purge(limit: number) {
    batch(limit);
    const now = this.now();
    let deleted = 0;
    for (const [key, rows] of this.#rows) {
      const kept = rows.filter((row) => {
        if (row.expiresAt > now || deleted === limit) return true;
        deleted++;
        return false;
      });
      if (kept.length) this.#rows.set(key, kept);
      else this.#rows.delete(key);
      if (deleted === limit) break;
    }
    return deleted;
  }
}
