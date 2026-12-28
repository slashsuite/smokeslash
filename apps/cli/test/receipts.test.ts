import { describe, expect, it } from "vitest";
import { executeVerify } from "../src/verify/command.ts";
import {
  FAKE_RECEIPT_INSPECTION_CHECK_ID,
  createFakeReceiptInspectionAdapter,
  inspectFakeReceipts,
  type CapturedReceipt,
  type ExpectedReceipt,
  type ReceiptInspectionCounts,
  type ReceiptInspectionEvaluation,
  type ReceiptInspectionInput,
  type ReceiptIssueCode,
  type ReceiptOutcome,
  type ReceiptPartition,
  type ReceiptReader,
} from "../src/verify/receipts.ts";
import { createAdapterRunner } from "../src/verify/runner.ts";

const SMOKE_PARTITION: ReceiptPartition = {
  application: "notes",
  tenant: "tenant-alpha-secret",
  kind: "smoke",
  workspaceId: "ws-smoke-1",
  runId: "run-42",
};

const UAT_PARTITION: ReceiptPartition = {
  application: "notes",
  tenant: "tenant-uat",
  kind: "uat",
  workspaceId: "ws-uat-shared",
};

const EXPECTED_DELIVERIES: readonly ExpectedReceipt[] = [
  {
    provider: "gmail",
    operation: "send",
    requestId: "req-gmail-1",
    outcome: "accepted",
    idempotencyKey: "idem-gmail-1",
    digest: "sha256-gmail-1",
  },
  {
    provider: "whatsapp",
    operation: "send",
    requestId: "req-wa-2",
    outcome: "accepted",
    digest: "sha256-wa-2",
  },
  {
    provider: "calendar",
    operation: "create_event",
    requestId: "req-cal-3",
    outcome: "refused",
  },
];

function makeReceipt(
  id: string,
  expected: ExpectedReceipt,
  partition: ReceiptPartition = SMOKE_PARTITION,
  overrides: Partial<CapturedReceipt> = {},
): CapturedReceipt {
  return { id, partition, ...expected, ...overrides };
}

function makeMatchingReceipts(partition: ReceiptPartition = SMOKE_PARTITION): CapturedReceipt[] {
  return EXPECTED_DELIVERIES.map((expected, index) =>
    makeReceipt(`cap-${String(index + 1)}`, expected, partition),
  );
}

describe("fake receipt inspection adapter", () => {
  it("passes when partition-scoped captured receipts match expected synthetic delivery evidence", async () => {
    const seenPartitions: ReceiptPartition[] = [];
    const readReceipts: ReceiptReader = async (partition) => {
      seenPartitions.push(partition);
      (partition as { tenant: string }).tenant = "mutated-by-reader";
      return makeMatchingReceipts(SMOKE_PARTITION);
    };
    const input: ReceiptInspectionInput = {
      partition: SMOKE_PARTITION,
      expected: EXPECTED_DELIVERIES,
      readReceipts,
    };

    const evaluation: ReceiptInspectionEvaluation = await inspectFakeReceipts(input);
    const expectedCounts: ReceiptInspectionCounts = {
      expected: 3,
      captured: 3,
      matched: 3,
      missing: 0,
      extra: 0,
      duplicate: 0,
      crossPartition: 0,
      mismatched: 0,
      malformed: 0,
    };

    expect(evaluation.passed).toBe(true);
    expect(evaluation.checkedCount).toBe(3);
    expect(evaluation.violationCount).toBe(0);
    expect(evaluation.counts).toEqual(expectedCounts);
    expect(evaluation.issues).toEqual([]);
    expect(evaluation.result).toEqual({
      id: FAKE_RECEIPT_INSPECTION_CHECK_ID,
      status: "passed",
      checkedCount: 3,
    });
    expect(seenPartitions).toHaveLength(1);
    expect(SMOKE_PARTITION.tenant).toBe("tenant-alpha-secret");
  });

  it("passes for a UAT partition with a synchronous reader via executeVerify", async () => {
    const expected: readonly ExpectedReceipt[] = [
      { provider: "http", operation: "post", requestId: "req-uat-1", outcome: "timeout" },
    ];
    const adapter = createFakeReceiptInspectionAdapter({
      partition: UAT_PARTITION,
      expected,
      readReceipts: () => [makeReceipt("cap-uat-1", expected[0]!, UAT_PARTITION)],
    });

    const run = await executeVerify(createAdapterRunner([adapter]), "json");

    expect(run.exitCode).toBe(0);
    expect(run.report.verdict).toBe("passed");
    expect(run.report.checks).toEqual([
      {
        id: FAKE_RECEIPT_INSPECTION_CHECK_ID,
        required: true,
        status: "passed",
        reasonCode: null,
        checkedCount: 1,
        violationCount: 0,
      },
    ]);
  });

  it("detects missing, extra, duplicate, and cross-partition receipts with counts only", async () => {
    const [first, second, third] = EXPECTED_DELIVERIES;
    const otherRunPartition: ReceiptPartition = { ...SMOKE_PARTITION, runId: "run-999" };
    const brokenFixtures: readonly unknown[] = [
      makeReceipt("cap-1", first!),
      makeReceipt("cap-1", first!),
      makeReceipt("cap-1b", first!),
      makeReceipt("cap-extra", {
        provider: "gmail",
        operation: "send",
        requestId: "req-unexpected-99",
        outcome: "accepted",
      }),
      makeReceipt("cap-other-run", second!, otherRunPartition),
      {
        ...makeReceipt("cap-live", third!, SMOKE_PARTITION),
        partition: {
          application: "notes",
          tenant: "tenant-alpha-secret",
          kind: "live",
          workspaceId: "live",
        },
      },
    ];

    const evaluation = await inspectFakeReceipts({
      partition: SMOKE_PARTITION,
      expected: EXPECTED_DELIVERIES,
      readReceipts: () => brokenFixtures,
    });
    const expectedIssues: readonly ReceiptIssueCode[] = [
      "duplicate_receipt",
      "duplicate_receipt",
      "extra_receipt",
      "cross_partition_receipt",
      "cross_partition_receipt",
      "missing_receipt",
      "missing_receipt",
    ];

    expect(evaluation.passed).toBe(false);
    expect(evaluation.checkedCount).toBe(3);
    expect(evaluation.violationCount).toBe(7);
    expect(evaluation.issues).toEqual(expectedIssues);
    expect(evaluation.counts).toEqual({
      expected: 3,
      captured: 6,
      matched: 1,
      missing: 2,
      extra: 1,
      duplicate: 2,
      crossPartition: 2,
      mismatched: 0,
      malformed: 0,
    });
    expect(evaluation.result).toEqual({
      id: FAKE_RECEIPT_INSPECTION_CHECK_ID,
      status: "failed",
      reasonCode: "receipt_mismatch",
      checkedCount: 3,
      violationCount: 7,
    });
  });

  it("detects cross-partition leaks across tenant, workspace, and kind", async () => {
    const expected = [EXPECTED_DELIVERIES[0]!];
    const leaked: readonly CapturedReceipt[] = [
      makeReceipt("cap-t", expected[0]!, { ...SMOKE_PARTITION, tenant: "other-tenant" }),
      makeReceipt("cap-w", expected[0]!, { ...SMOKE_PARTITION, workspaceId: "ws-other" }),
      makeReceipt("cap-u", expected[0]!, UAT_PARTITION),
    ];

    const evaluation = await inspectFakeReceipts({
      partition: SMOKE_PARTITION,
      expected,
      readReceipts: () => leaked,
    });

    expect(evaluation.passed).toBe(false);
    expect(evaluation.counts.crossPartition).toBe(3);
    expect(evaluation.counts.missing).toBe(1);
    expect(evaluation.counts.matched).toBe(0);
    expect(evaluation.violationCount).toBe(4);
  });

  it("detects outcome, idempotencyKey, and digest mismatches", async () => {
    const [first, second] = EXPECTED_DELIVERIES;
    const wrongOutcome: ReceiptOutcome = "refused";
    const evaluation = await inspectFakeReceipts({
      partition: SMOKE_PARTITION,
      expected: [first!, second!],
      readReceipts: () => [
        makeReceipt("cap-1", first!, SMOKE_PARTITION, {
          outcome: wrongOutcome,
          idempotencyKey: "wrong-idem",
        }),
        makeReceipt("cap-2", second!, SMOKE_PARTITION, { digest: "sha256-wrong" }),
      ],
    });

    expect(evaluation.passed).toBe(false);
    expect(evaluation.counts.mismatched).toBe(2);
    expect(evaluation.counts.matched).toBe(0);
    expect(evaluation.issues).toEqual(["receipt_evidence_mismatch", "receipt_evidence_mismatch"]);
  });

  it("fails closed on invalid partition, empty or duplicate expected fixtures, and bad reader", async () => {
    const invalidPartition = await inspectFakeReceipts({
      partition: { application: "notes", tenant: "t", kind: "live", workspaceId: "live" },
      expected: EXPECTED_DELIVERIES,
      readReceipts: () => [],
    });
    expect(invalidPartition.issues).toEqual(["invalid_partition"]);

    const emptyExpected = await inspectFakeReceipts({
      partition: SMOKE_PARTITION,
      expected: [],
      readReceipts: () => [],
    });
    expect(emptyExpected.issues).toEqual(["empty_expected_receipts"]);

    const duplicateExpected = await inspectFakeReceipts({
      partition: SMOKE_PARTITION,
      expected: [EXPECTED_DELIVERIES[0]!, EXPECTED_DELIVERIES[0]!],
      readReceipts: () => makeMatchingReceipts(),
    });
    expect(duplicateExpected.issues).toEqual(["duplicate_expected_receipt"]);

    const badReader = await inspectFakeReceipts({
      partition: SMOKE_PARTITION,
      expected: [EXPECTED_DELIVERIES[0]!],
      readReceipts: "not-a-fn",
    });
    expect(badReader.issues).toEqual(["invalid_reader"]);
  });

  it("handles reader errors and malformed receipts without leaking arbitrary details", async () => {
    const secretToken = "SECRET_TOKEN_DO_NOT_LEAK_98765";
    const failingAdapter = createFakeReceiptInspectionAdapter({
      partition: SMOKE_PARTITION,
      expected: [EXPECTED_DELIVERIES[0]!],
      readReceipts: () => Promise.reject(new Error(`db exploded: ${secretToken}`)),
    });

    const errorRun = await executeVerify(createAdapterRunner([failingAdapter]), "json");
    expect(errorRun.exitCode).toBe(1);
    expect(errorRun.report.checks[0]?.reasonCode).toBe("check_execution_error");
    expect(errorRun.output).not.toContain(secretToken);
    expect(errorRun.output).not.toContain("tenant-alpha-secret");
    expect(errorRun.output).not.toContain("req-gmail-1");

    const throwingReceipt: Record<string, unknown> = {};
    Object.defineProperty(throwingReceipt, "partition", {
      get() {
        throw new Error(secretToken);
      },
    });
    const malformedAdapter = createFakeReceiptInspectionAdapter({
      partition: SMOKE_PARTITION,
      expected: [EXPECTED_DELIVERIES[0]!],
      readReceipts: () => [throwingReceipt, { id: "", partition: SMOKE_PARTITION }],
    });

    const malformedRun = await executeVerify(createAdapterRunner([malformedAdapter]), "human");
    expect(malformedRun.exitCode).toBe(1);
    expect(malformedRun.report.checks[0]?.reasonCode).toBe("receipt_mismatch");
    expect(malformedRun.report.checks[0]?.violationCount).toBe(3);
    expect(malformedRun.output).not.toContain(secretToken);
    expect(malformedRun.output).not.toContain("tenant-alpha-secret");
    expect(malformedRun.output).not.toContain("req-gmail-1");
  });
});
