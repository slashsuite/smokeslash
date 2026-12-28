import { BASELINE_COMPARISON_CHECK_ID, createBaselineComparisonAdapter } from "./baseline.ts";
import { OWNERSHIP_CLEANUP_CHECK_ID } from "./cleanup.ts";
import { createExampleAdapters } from "./example-fixtures.ts";
import { DECLARED_TABLES_AND_GRANTS_CHECK_ID } from "./grants.ts";
import { buildVerifyReport } from "./model.ts";
import { QUEUE_PROPAGATION_CHECK_ID } from "./queue.ts";
import { FAKE_RECEIPT_INSPECTION_CHECK_ID } from "./receipts.ts";
import { ROLE_SCOPED_READS_AND_WRITES_CHECK_ID } from "./roles.ts";
import { createAdapterRunner, type VerifyRunner } from "./runner.ts";
import { VERIFY_SCOPE_BOUNDARY, type VerifyCheckEntry, type VerifyReport } from "./types.ts";

export const EXAMPLE_CHECK_IDS = [
  DECLARED_TABLES_AND_GRANTS_CHECK_ID,
  ROLE_SCOPED_READS_AND_WRITES_CHECK_ID,
  QUEUE_PROPAGATION_CHECK_ID,
  BASELINE_COMPARISON_CHECK_ID,
  FAKE_RECEIPT_INSPECTION_CHECK_ID,
  OWNERSHIP_CLEANUP_CHECK_ID,
] as const;

export type ExampleCheckId = (typeof EXAMPLE_CHECK_IDS)[number];

const EXAMPLE_CHECK_ID_SET: ReadonlySet<string> = new Set(EXAMPLE_CHECK_IDS);

const PRIOR_EXAMPLE_CHECKS: readonly VerifyCheckEntry[] = [
  {
    id: DECLARED_TABLES_AND_GRANTS_CHECK_ID,
    required: true,
    status: "passed",
    reasonCode: null,
    checkedCount: 4,
    violationCount: 0,
  },
  {
    id: ROLE_SCOPED_READS_AND_WRITES_CHECK_ID,
    required: true,
    status: "passed",
    reasonCode: null,
    checkedCount: 10,
    violationCount: 0,
  },
  {
    id: QUEUE_PROPAGATION_CHECK_ID,
    required: true,
    status: "passed",
    reasonCode: null,
    checkedCount: 3,
    violationCount: 0,
  },
  {
    id: FAKE_RECEIPT_INSPECTION_CHECK_ID,
    required: true,
    status: "passed",
    reasonCode: null,
    checkedCount: 2,
    violationCount: 0,
  },
  {
    id: OWNERSHIP_CLEANUP_CHECK_ID,
    required: true,
    status: "passed",
    reasonCode: null,
    checkedCount: 6,
    violationCount: 0,
  },
];

const PRIOR_EXAMPLE_BASELINE: VerifyReport = {
  schemaVersion: 1,
  verdict: "passed",
  exitCode: 0,
  counts: {
    registered: 5,
    required: 5,
    passed: 5,
    failed: 0,
    exempted: 0,
    unconfigured: 0,
    unsupported: 0,
    missing: 0,
    incompleteRequired: 0,
    unregistered: 0,
    duplicate: 0,
  },
  checks: PRIOR_EXAMPLE_CHECKS,
  scope: VERIFY_SCOPE_BOUNDARY,
};

const BROKEN_PRIOR_EXAMPLE_BASELINE: VerifyReport = {
  schemaVersion: 1,
  verdict: "passed",
  exitCode: 0,
  counts: {
    registered: 6,
    required: 6,
    passed: 6,
    failed: 0,
    exempted: 0,
    unconfigured: 0,
    unsupported: 0,
    missing: 0,
    incompleteRequired: 0,
    unregistered: 0,
    duplicate: 0,
  },
  checks: [
    ...PRIOR_EXAMPLE_CHECKS,
    {
      id: "archived-isolation-check",
      required: true,
      status: "passed",
      reasonCode: null,
      checkedCount: 1,
      violationCount: 0,
    },
  ],
  scope: VERIFY_SCOPE_BOUNDARY,
};

export function isExampleCheckId(value: string): value is ExampleCheckId {
  return EXAMPLE_CHECK_ID_SET.has(value);
}

export function createExampleVerifyRunner(broken?: ExampleCheckId): VerifyRunner {
  const nonBaselineBroken = broken === BASELINE_COMPARISON_CHECK_ID ? undefined : broken;
  const nonBaselineRunner = createAdapterRunner(createExampleAdapters(nonBaselineBroken));
  const prior =
    broken === BASELINE_COMPARISON_CHECK_ID
      ? BROKEN_PRIOR_EXAMPLE_BASELINE
      : PRIOR_EXAMPLE_BASELINE;

  return {
    registeredChecks: [
      ...nonBaselineRunner.registeredChecks,
      { id: BASELINE_COMPARISON_CHECK_ID, required: true },
    ],
    run: async () => {
      const nonBaselineResults = await nonBaselineRunner.run();
      const currentReport = buildVerifyReport(
        nonBaselineRunner.registeredChecks,
        nonBaselineResults,
      );
      const baselineAdapter = createBaselineComparisonAdapter({ prior, current: currentReport });
      const baselineResults = await createAdapterRunner([baselineAdapter]).run();
      return [...nonBaselineResults, ...baselineResults];
    },
  };
}
