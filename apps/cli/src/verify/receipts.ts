import type { VerifyCheckAdapter } from "./runner.ts";
import type { VerifyCheckResult } from "./types.ts";

export const FAKE_RECEIPT_INSPECTION_CHECK_ID = "fake-receipt-inspection";

export type ReceiptOutcome = "accepted" | "duplicate" | "refused" | "timeout";

export type ReceiptPartition = Readonly<{
  application: string;
  tenant: string;
  workspaceId: string;
}> &
  ({ readonly kind: "uat" } | { readonly kind: "smoke"; readonly runId: string });

export interface ExpectedReceipt {
  readonly provider: string;
  readonly operation: string;
  readonly requestId: string;
  readonly outcome: ReceiptOutcome;
  readonly idempotencyKey?: string;
  readonly digest?: string;
}

export interface CapturedReceipt extends ExpectedReceipt {
  readonly id: string;
  readonly partition: ReceiptPartition;
}

export type ReceiptReader<TCaptured = CapturedReceipt> = (
  partition: ReceiptPartition,
) => readonly TCaptured[] | Promise<readonly TCaptured[]>;

export interface ReceiptInspectionInput<
  TPartition = ReceiptPartition,
  TExpected = ExpectedReceipt,
  TCaptured = CapturedReceipt,
  TReader = ReceiptReader<TCaptured>,
> {
  readonly partition: TPartition;
  readonly expected: readonly TExpected[];
  readonly readReceipts: TReader;
  readonly required?: boolean;
}

export type ReceiptIssueCode =
  | "invalid_partition"
  | "invalid_reader"
  | "empty_expected_receipts"
  | "malformed_expected_receipt"
  | "duplicate_expected_receipt"
  | "reader_error"
  | "malformed_receipt"
  | "cross_partition_receipt"
  | "duplicate_receipt"
  | "extra_receipt"
  | "missing_receipt"
  | "receipt_evidence_mismatch";

export interface ReceiptInspectionCounts {
  readonly expected: number;
  readonly captured: number;
  readonly matched: number;
  readonly missing: number;
  readonly extra: number;
  readonly duplicate: number;
  readonly crossPartition: number;
  readonly mismatched: number;
  readonly malformed: number;
}

export interface ReceiptInspectionEvaluation {
  readonly passed: boolean;
  readonly checkedCount: number;
  readonly violationCount: number;
  readonly counts: ReceiptInspectionCounts;
  readonly issues: readonly ReceiptIssueCode[];
  readonly result: VerifyCheckResult;
}

type MutableCounts = { -readonly [K in keyof ReceiptInspectionCounts]: number };
type IssueCounterKey = Exclude<keyof MutableCounts, "expected" | "captured" | "matched">;
type IssuePair = readonly [IssueCounterKey, ReceiptIssueCode];
type InspectionState = {
  target: ReceiptPartition;
  expectedByKey: ReadonlyMap<string, ExpectedReceipt>;
  seenIds: Set<string>;
  seenKeys: Set<string>;
  issues: ReceiptIssueCode[];
  counts: MutableCounts;
};

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isNonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const isOptNonEmpty = (v: unknown): v is string | undefined => v === undefined || isNonEmpty(v);
const isReader = (v: unknown): v is ReceiptReader<unknown> => typeof v === "function";
const parseOutcome = (v: unknown): ReceiptOutcome | null =>
  v === "accepted" || v === "duplicate" || v === "refused" || v === "timeout" ? v : null;
const deliveryKey = (r: Pick<ExpectedReceipt, "provider" | "operation" | "requestId">): string =>
  JSON.stringify([r.provider, r.operation, r.requestId]);

function parsePartition(raw: unknown): ReceiptPartition | null {
  if (!isPlainObject(raw)) return null;
  const { application, tenant, workspaceId, kind, runId } = raw;
  if (!isNonEmpty(application) || !isNonEmpty(tenant) || !isNonEmpty(workspaceId)) return null;
  if (kind === "uat" && runId === undefined) return { application, tenant, kind, workspaceId };
  return kind === "smoke" && isNonEmpty(runId)
    ? { application, tenant, kind, workspaceId, runId }
    : null;
}

const partitionsEqual = (a: ReceiptPartition, b: ReceiptPartition): boolean =>
  a.application === b.application &&
  a.tenant === b.tenant &&
  a.kind === b.kind &&
  a.workspaceId === b.workspaceId &&
  (a.kind === "smoke" && b.kind === "smoke" ? a.runId === b.runId : true);

function parseExpectedReceipt(raw: unknown): ExpectedReceipt | null {
  if (!isPlainObject(raw)) return null;
  const { provider, operation, requestId, idempotencyKey, digest } = raw;
  const outcome = parseOutcome(raw["outcome"]);
  if (
    !isNonEmpty(provider) ||
    !isNonEmpty(operation) ||
    !isNonEmpty(requestId) ||
    outcome === null ||
    !isOptNonEmpty(idempotencyKey) ||
    !isOptNonEmpty(digest)
  ) {
    return null;
  }
  return {
    provider,
    operation,
    requestId,
    outcome,
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    ...(digest !== undefined ? { digest } : {}),
  };
}

function indexExpectedReceipts(rawExpected: unknown): {
  byKey: Map<string, ExpectedReceipt>;
  issues: ReceiptIssueCode[];
} {
  const byKey = new Map<string, ExpectedReceipt>();
  const issues: ReceiptIssueCode[] = [];
  if (!Array.isArray(rawExpected)) return { byKey, issues: ["malformed_expected_receipt"] };
  if (rawExpected.length === 0) return { byKey, issues: ["empty_expected_receipts"] };
  for (const item of rawExpected) {
    const parsed = parseExpectedReceipt(item);
    if (parsed === null) {
      issues.push("malformed_expected_receipt");
      continue;
    }
    const key = deliveryKey(parsed);
    if (byKey.has(key)) issues.push("duplicate_expected_receipt");
    else byKey.set(key, parsed);
  }
  return { byKey, issues };
}

function classifyReceiptPartition(
  rawPartition: unknown,
  target: ReceiptPartition,
): "same" | "cross_partition" | "malformed" {
  if (isPlainObject(rawPartition) && rawPartition["kind"] === "live") return "cross_partition";
  const parsed = parsePartition(rawPartition);
  if (parsed === null) return "malformed";
  return partitionsEqual(parsed, target) ? "same" : "cross_partition";
}

const evidenceMatches = (expected: ExpectedReceipt, captured: ExpectedReceipt): boolean =>
  captured.outcome === expected.outcome &&
  (expected.idempotencyKey === undefined || captured.idempotencyKey === expected.idempotencyKey) &&
  (expected.digest === undefined || captured.digest === expected.digest);

const emptyCounts = (expected: number): MutableCounts => ({
  expected,
  captured: 0,
  matched: 0,
  missing: 0,
  extra: 0,
  duplicate: 0,
  crossPartition: 0,
  mismatched: 0,
  malformed: 0,
});

function buildEvaluation(
  checkedCount: number,
  counts: ReceiptInspectionCounts,
  issues: readonly ReceiptIssueCode[],
  reasonCode: "receipt_mismatch" | "check_execution_error" = "receipt_mismatch",
): ReceiptInspectionEvaluation {
  const passed = issues.length === 0;
  const result: VerifyCheckResult = passed
    ? { id: FAKE_RECEIPT_INSPECTION_CHECK_ID, status: "passed", checkedCount }
    : {
        id: FAKE_RECEIPT_INSPECTION_CHECK_ID,
        status: "failed",
        reasonCode,
        checkedCount,
        violationCount: issues.length,
      };
  return { passed, checkedCount, violationCount: issues.length, counts, issues, result };
}

function matchInPartitionReceipt(
  id: string,
  body: ExpectedReceipt,
  state: InspectionState,
): IssuePair | null {
  if (state.seenIds.has(id)) return ["duplicate", "duplicate_receipt"];
  state.seenIds.add(id);
  const key = deliveryKey(body);
  const expected = state.expectedByKey.get(key);
  if (expected === undefined) return ["extra", "extra_receipt"];
  if (state.seenKeys.has(key)) return ["duplicate", "duplicate_receipt"];
  state.seenKeys.add(key);
  if (!evidenceMatches(expected, body)) return ["mismatched", "receipt_evidence_mismatch"];
  state.counts.matched += 1;
  return null;
}

function inspectSingleReceipt(item: unknown, state: InspectionState): IssuePair | null {
  try {
    if (!isPlainObject(item)) return ["malformed", "malformed_receipt"];
    const status = classifyReceiptPartition(item["partition"], state.target);
    if (status === "cross_partition") return ["crossPartition", "cross_partition_receipt"];
    const id = item["id"];
    const body = status === "same" ? parseExpectedReceipt(item) : null;
    return isNonEmpty(id) && body !== null
      ? matchInPartitionReceipt(id, body, state)
      : ["malformed", "malformed_receipt"];
  } catch {
    return ["malformed", "malformed_receipt"];
  }
}

function inspectCapturedList(
  rawReceipts: readonly unknown[],
  target: ReceiptPartition,
  expectedByKey: ReadonlyMap<string, ExpectedReceipt>,
) {
  const counts = emptyCounts(expectedByKey.size);
  counts.captured = rawReceipts.length;
  const state: InspectionState = {
    target,
    expectedByKey,
    seenIds: new Set(),
    seenKeys: new Set(),
    issues: [],
    counts,
  };
  for (const item of rawReceipts) {
    const issue = inspectSingleReceipt(item, state);
    if (issue !== null) {
      state.counts[issue[0]] += 1;
      state.issues.push(issue[1]);
    }
  }
  for (const key of expectedByKey.keys()) {
    if (!state.seenKeys.has(key)) {
      state.counts.missing += 1;
      state.issues.push("missing_receipt");
    }
  }
  return { counts: state.counts, issues: state.issues };
}

export async function inspectFakeReceipts(
  input: ReceiptInspectionInput<unknown, unknown, unknown, unknown>,
): Promise<ReceiptInspectionEvaluation> {
  if (!isPlainObject(input)) {
    return buildEvaluation(0, emptyCounts(0), [
      "invalid_partition",
      "invalid_reader",
      "malformed_expected_receipt",
    ]);
  }
  const partition = parsePartition(input.partition);
  const expected = indexExpectedReceipts(input.expected);
  const reader = isReader(input.readReceipts) ? input.readReceipts : null;
  const preIssues: ReceiptIssueCode[] = [...expected.issues];
  if (partition === null) preIssues.unshift("invalid_partition");
  if (reader === null) preIssues.push("invalid_reader");
  if (preIssues.length > 0 || partition === null || reader === null) {
    return buildEvaluation(0, emptyCounts(expected.byKey.size), preIssues);
  }
  let rawReceipts: unknown;
  try {
    rawReceipts = await reader({ ...partition });
  } catch {
    return buildEvaluation(
      0,
      emptyCounts(expected.byKey.size),
      ["reader_error"],
      "check_execution_error",
    );
  }
  if (!Array.isArray(rawReceipts)) {
    const counts = emptyCounts(expected.byKey.size);
    counts.malformed = 1;
    return buildEvaluation(expected.byKey.size, counts, ["malformed_receipt"]);
  }
  const { counts, issues } = inspectCapturedList(rawReceipts, partition, expected.byKey);
  return buildEvaluation(expected.byKey.size, counts, issues);
}

export function createFakeReceiptInspectionAdapter(
  input: ReceiptInspectionInput<unknown, unknown, unknown, unknown>,
): VerifyCheckAdapter {
  let required = true;
  try {
    if (isPlainObject(input) && typeof input.required === "boolean") required = input.required;
  } catch {
    required = true;
  }
  return {
    check: { id: FAKE_RECEIPT_INSPECTION_CHECK_ID, required },
    run: async () => (await inspectFakeReceipts(input)).result,
  };
}
