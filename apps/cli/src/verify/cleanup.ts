import type { VerifyCheckAdapter } from "./runner.ts";
import type { VerifyCheckResult } from "./types.ts";

export const OWNERSHIP_CLEANUP_CHECK_ID = "ownership-cleanup";

export type InventoryRowScope =
  | { readonly kind: "live" }
  | { readonly kind: "uat"; readonly workspaceId: string }
  | { readonly kind: "smoke"; readonly workspaceId: string; readonly runId: string };

export interface SmokeOwnershipTarget {
  readonly application: string;
  readonly tenant: string;
  readonly kind: "smoke";
  readonly workspaceId: string;
  readonly runId: string;
}

export interface InventoryRow {
  readonly table: string;
  readonly rowId: string;
  readonly application: string;
  readonly tenant: string;
  readonly scope: InventoryRowScope;
  readonly digest?: string;
}

export type SnapshotSource<TRow = InventoryRow> =
  | readonly TRow[]
  | (() => readonly TRow[] | Promise<readonly TRow[]>);

export interface OwnershipCleanupInput<
  TTarget = SmokeOwnershipTarget,
  TBefore = SnapshotSource,
  TAfter = SnapshotSource,
> {
  readonly target: TTarget;
  readonly before: TBefore;
  readonly after: TAfter;
  readonly required?: boolean;
}

export type OwnershipCleanupIssueCode =
  | "invalid_target"
  | "missing_snapshot"
  | "malformed_snapshot"
  | "snapshot_reader_error"
  | "empty_snapshot"
  | "no_owned_rows"
  | "no_unrelated_rows"
  | "malformed_row"
  | "duplicate_row"
  | "owned_row_not_removed"
  | "unrelated_row_deleted"
  | "unrelated_row_mutated"
  | "unexpected_after_row";

export interface OwnershipCleanupCounts {
  readonly beforeTotal: number;
  readonly afterTotal: number;
  readonly ownedBefore: number;
  readonly ownedRemoved: number;
  readonly ownedRemaining: number;
  readonly unrelatedBefore: number;
  readonly unrelatedRetained: number;
  readonly unrelatedDeleted: number;
  readonly unrelatedMutated: number;
  readonly unexpectedAfter: number;
  readonly duplicate: number;
  readonly malformed: number;
}

export interface OwnershipCleanupEvaluation {
  readonly passed: boolean;
  readonly checkedCount: number;
  readonly violationCount: number;
  readonly counts: OwnershipCleanupCounts;
  readonly issues: readonly OwnershipCleanupIssueCode[];
  readonly result: VerifyCheckResult;
}

type MutableCounts = { -readonly [K in keyof OwnershipCleanupCounts]: number };
type ResolvedSnapshot =
  | { readonly ok: true; readonly rows: readonly unknown[] }
  | {
      readonly ok: false;
      readonly issue: OwnershipCleanupIssueCode;
      readonly readerError: boolean;
    };

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const isOptStr = (v: unknown): v is string | undefined => v === undefined || isStr(v);
const isFn = (v: unknown): v is () => unknown => typeof v === "function";
const rowKey = (r: Pick<InventoryRow, "table" | "rowId">): string =>
  JSON.stringify([r.table, r.rowId]);
const rowSig = (r: InventoryRow): string =>
  JSON.stringify([r.table, r.rowId, r.application, r.tenant, r.digest ?? null, r.scope]);

const emptyCounts = (): MutableCounts => ({
  beforeTotal: 0,
  afterTotal: 0,
  ownedBefore: 0,
  ownedRemoved: 0,
  ownedRemaining: 0,
  unrelatedBefore: 0,
  unrelatedRetained: 0,
  unrelatedDeleted: 0,
  unrelatedMutated: 0,
  unexpectedAfter: 0,
  duplicate: 0,
  malformed: 0,
});

function parseTarget(raw: unknown): SmokeOwnershipTarget | null {
  try {
    if (!isObj(raw)) return null;
    const { application, tenant, kind, workspaceId, runId } = raw;
    if (kind !== "smoke" || !isStr(application) || !isStr(tenant)) return null;
    if (!isStr(workspaceId) || !isStr(runId)) return null;
    return { application, tenant, kind, workspaceId, runId };
  } catch {
    return null;
  }
}

function parseNonLiveScope(k: unknown, w: unknown, r: unknown): InventoryRowScope | null {
  if (k === "uat" && isStr(w) && r === undefined) return { kind: "uat", workspaceId: w };
  if (k === "smoke" && isStr(w) && isStr(r)) return { kind: "smoke", workspaceId: w, runId: r };
  return null;
}

function parseScope(raw: unknown): InventoryRowScope | null {
  if (!isObj(raw)) return null;
  const { kind, workspaceId, runId } = raw;
  if (kind === "live") {
    return workspaceId === undefined && runId === undefined ? { kind: "live" } : null;
  }
  return parseNonLiveScope(kind, workspaceId, runId);
}

function parseRow(raw: unknown): InventoryRow | null {
  try {
    if (!isObj(raw)) return null;
    const { table, rowId, application, tenant, digest } = raw;
    const scope = parseScope(raw["scope"]);
    if (!isStr(table) || !isStr(rowId) || !isStr(application) || !isStr(tenant)) return null;
    if (scope === null || !isOptStr(digest)) return null;
    const base = { table, rowId, application, tenant, scope };
    return digest === undefined ? base : { ...base, digest };
  } catch {
    return null;
  }
}

const isOwned = (r: InventoryRow, t: SmokeOwnershipTarget): boolean =>
  r.application === t.application &&
  r.tenant === t.tenant &&
  r.scope.kind === "smoke" &&
  r.scope.workspaceId === t.workspaceId &&
  r.scope.runId === t.runId;

function buildEvaluation(
  checkedCount: number,
  counts: OwnershipCleanupCounts,
  issues: readonly OwnershipCleanupIssueCode[],
  reasonCode: "ownership_violation" | "check_execution_error" = "ownership_violation",
): OwnershipCleanupEvaluation {
  const passed = issues.length === 0;
  const result: VerifyCheckResult = passed
    ? { id: OWNERSHIP_CLEANUP_CHECK_ID, status: "passed", checkedCount }
    : {
        id: OWNERSHIP_CLEANUP_CHECK_ID,
        status: "failed",
        reasonCode,
        checkedCount,
        violationCount: issues.length,
      };
  return { passed, checkedCount, violationCount: issues.length, counts, issues, result };
}

const badSnap = (issue: OwnershipCleanupIssueCode, readerError = false): ResolvedSnapshot => ({
  ok: false,
  issue,
  readerError,
});

const inspectStatic = (rawSource: unknown): ResolvedSnapshot | null => {
  if (rawSource === undefined || rawSource === null) return badSnap("missing_snapshot");
  if (Array.isArray(rawSource)) return { ok: true, rows: rawSource };
  return isFn(rawSource) ? null : badSnap("malformed_snapshot");
};

async function resolveSnapshot(rawSource: unknown): Promise<ResolvedSnapshot> {
  const staticSnap = inspectStatic(rawSource);
  if (staticSnap !== null || !isFn(rawSource)) return staticSnap ?? badSnap("malformed_snapshot");
  try {
    const resolved: unknown = await rawSource();
    return Array.isArray(resolved) ? { ok: true, rows: resolved } : badSnap("malformed_snapshot");
  } catch {
    return badSnap("snapshot_reader_error", true);
  }
}

type EvalState = { counts: MutableCounts; issues: OwnershipCleanupIssueCode[] };
type CapturedBefore = { byKey: ReadonlyMap<string, InventoryRow>; state: EvalState };

const isBeforeSafe = ({ state: { counts, issues } }: CapturedBefore): boolean =>
  issues.length === 0 && counts.ownedBefore > 0 && counts.unrelatedBefore > 0;
const isReaderErr = (s: ResolvedSnapshot | null): boolean => s !== null && !s.ok && s.readerError;

function hit(state: EvalState, key: keyof MutableCounts, code: OwnershipCleanupIssueCode): void {
  state.counts[key] += 1;
  state.issues.push(code);
}

function indexSnapshot(rawRows: readonly unknown[], state: EvalState): Map<string, InventoryRow> {
  const byKey = new Map<string, InventoryRow>();
  for (const rawRow of rawRows) {
    const parsed = parseRow(rawRow);
    if (parsed === null) hit(state, "malformed", "malformed_row");
    else if (byKey.has(rowKey(parsed))) hit(state, "duplicate", "duplicate_row");
    else byKey.set(rowKey(parsed), parsed);
  }
  return byKey;
}

function captureBefore(target: SmokeOwnershipTarget, rows: readonly unknown[]): CapturedBefore {
  const state: EvalState = { counts: emptyCounts(), issues: [] };
  state.counts.beforeTotal = rows.length;
  const byKey = indexSnapshot(rows, state);
  for (const row of byKey.values()) {
    state.counts[isOwned(row, target) ? "ownedBefore" : "unrelatedBefore"] += 1;
  }
  return { byKey, state };
}

function compareSnapshots(
  target: SmokeOwnershipTarget,
  beforeByKey: ReadonlyMap<string, InventoryRow>,
  afterByKey: ReadonlyMap<string, InventoryRow>,
  state: EvalState,
): void {
  for (const [key, beforeRow] of beforeByKey) {
    const afterRow = afterByKey.get(key);
    if (isOwned(beforeRow, target)) {
      if (afterRow !== undefined) hit(state, "ownedRemaining", "owned_row_not_removed");
      else state.counts.ownedRemoved += 1;
    } else if (afterRow === undefined) hit(state, "unrelatedDeleted", "unrelated_row_deleted");
    else if (rowSig(beforeRow) !== rowSig(afterRow))
      hit(state, "unrelatedMutated", "unrelated_row_mutated");
    else state.counts.unrelatedRetained += 1;
  }
  for (const key of afterByKey.keys()) {
    if (!beforeByKey.has(key)) hit(state, "unexpectedAfter", "unexpected_after_row");
  }
}

function evaluateCaptured(
  target: SmokeOwnershipTarget,
  before: CapturedBefore,
  afterRows: readonly unknown[] | null,
): OwnershipCleanupEvaluation {
  const { counts } = before.state;
  const issues: OwnershipCleanupIssueCode[] = counts.beforeTotal === 0 ? ["empty_snapshot"] : [];
  if (afterRows !== null) {
    counts.afterTotal = afterRows.length;
    if (afterRows.length === 0) issues.push("empty_snapshot");
  }
  issues.push(...before.state.issues);
  const state: EvalState = { counts, issues };
  if (afterRows !== null) {
    compareSnapshots(target, before.byKey, indexSnapshot(afterRows, state), state);
  }
  if (counts.beforeTotal > 0 && counts.ownedBefore === 0) issues.push("no_owned_rows");
  if (counts.beforeTotal > 0 && counts.unrelatedBefore === 0) issues.push("no_unrelated_rows");
  return buildEvaluation(before.byKey.size, counts, issues);
}

function preFailure(
  target: SmokeOwnershipTarget | null,
  b: ResolvedSnapshot | null,
  a: ResolvedSnapshot | null,
): OwnershipCleanupEvaluation {
  const pre: OwnershipCleanupIssueCode[] = [];
  if (target === null) pre.push("invalid_target");
  if (b !== null && !b.ok) pre.push(b.issue);
  if (a !== null && !a.ok) pre.push(a.issue);
  const reason = isReaderErr(b) || isReaderErr(a) ? "check_execution_error" : "ownership_violation";
  return buildEvaluation(0, emptyCounts(), pre, reason);
}

export async function verifyOwnershipCleanup(
  input: OwnershipCleanupInput<unknown, unknown, unknown>,
): Promise<OwnershipCleanupEvaluation> {
  if (!isObj(input))
    return preFailure(null, badSnap("missing_snapshot"), badSnap("missing_snapshot"));
  let raw: readonly [unknown, unknown, unknown];
  try {
    raw = [input["target"], input["before"], input["after"]];
  } catch {
    return buildEvaluation(0, emptyCounts(), ["invalid_target"], "check_execution_error");
  }
  const target = parseTarget(raw[0]);
  if (target === null) return preFailure(null, inspectStatic(raw[1]), inspectStatic(raw[2]));
  const b = await resolveSnapshot(raw[1]);
  if (!b.ok) return preFailure(target, b, inspectStatic(raw[2]));
  const before = captureBefore(target, b.rows);
  if (!isBeforeSafe(before) && isFn(raw[2])) return evaluateCaptured(target, before, null);
  const a = await resolveSnapshot(raw[2]);
  return a.ok ? evaluateCaptured(target, before, a.rows) : preFailure(target, b, a);
}

export function createOwnershipCleanupAdapter(
  input: OwnershipCleanupInput<unknown, unknown, unknown>,
): VerifyCheckAdapter {
  let required = true;
  try {
    if (isObj(input) && typeof input.required === "boolean") required = input.required;
  } catch {
    required = true;
  }
  return {
    check: { id: OWNERSHIP_CLEANUP_CHECK_ID, required },
    run: async () => (await verifyOwnershipCleanup(input)).result,
  };
}
