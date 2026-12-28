import { describe, expect, it } from "vitest";
import {
  BASELINE_COMPARISON_CHECK_ID,
  compareBaselineReports,
  createBaselineComparisonAdapter,
  type BaselineComparisonInput,
} from "../src/verify/baseline.ts";
import { executeVerify } from "../src/verify/command.ts";
import { buildVerifyReport } from "../src/verify/model.ts";
import { createAdapterRunner } from "../src/verify/runner.ts";
import type { RegisteredCheck, VerifyCheckResult, VerifyReport } from "../src/verify/types.ts";

const pass = (id: string, checkedCount: number): VerifyCheckResult => ({
  id,
  status: "passed",
  checkedCount,
});
const exempt = (id: string): VerifyCheckResult => ({
  id,
  status: "exempted",
  reasonCode: "explicitly_exempted_by_policy",
});
const unsup = (id: string): VerifyCheckResult => ({
  id,
  status: "unsupported",
  reasonCode: "capability_unsupported",
});
const makeReport = (entries: readonly (readonly [boolean, VerifyCheckResult])[]): VerifyReport =>
  buildVerifyReport(
    entries.map(([required, result]) => ({ id: result.id, required })),
    entries.map(([, result]) => result),
  );
const runVerify = (prior: unknown, current: unknown, format: "human" | "json") =>
  executeVerify(createAdapterRunner([createBaselineComparisonAdapter({ prior, current })]), format);
const issuesOf = (prior: unknown, current: unknown) =>
  compareBaselineReports({ prior, current }).issues;

const SYNTHETIC_CHECKS: readonly RegisteredCheck[] = [
  { id: "declared-tables-and-grants", required: true },
  { id: "role-scoped-reads-and-writes", required: true },
  { id: "queue-propagation", required: true },
  { id: "ownership-cleanup", required: false },
];
const SYNTHETIC_RESULTS: readonly VerifyCheckResult[] = [
  pass("declared-tables-and-grants", 4),
  pass("role-scoped-reads-and-writes", 3),
  exempt("queue-propagation"),
  unsup("ownership-cleanup"),
];
const makePassingReport = (
  checks: readonly RegisteredCheck[] = SYNTHETIC_CHECKS,
  results: readonly VerifyCheckResult[] = SYNTHETIC_RESULTS,
): VerifyReport => buildVerifyReport(checks, results);

describe("baseline-report-comparison adapter (synthetic passing)", () => {
  it("passes when prior and current isolation evidence match by ID independent of order", async () => {
    const prior = makePassingReport();
    const current = makePassingReport(
      SYNTHETIC_CHECKS.toReversed(),
      SYNTHETIC_RESULTS.toReversed(),
    );
    const typedInput: BaselineComparisonInput = { prior, current };
    const adapter = createBaselineComparisonAdapter(typedInput);
    expect(adapter.check).toEqual({ id: BASELINE_COMPARISON_CHECK_ID, required: true });

    const verified = await executeVerify(createAdapterRunner([adapter]), "json");
    expect(verified.exitCode).toBe(0);
    expect(verified.report.verdict).toBe("passed");
    expect(verified.report.checks).toEqual([
      {
        id: BASELINE_COMPARISON_CHECK_ID,
        required: true,
        status: "passed",
        reasonCode: null,
        checkedCount: 3,
        violationCount: 0,
      },
    ]);
  });

  it("allows expanded coverage, higher counts, and upgrading exempted checks to passed", () => {
    const current = makeReport([
      [true, pass("fake-receipt-inspection", 2)],
      [true, pass("queue-propagation", 1)],
      [true, pass("role-scoped-reads-and-writes", 5)],
      [true, pass("declared-tables-and-grants", 6)],
      [true, pass("ownership-cleanup", 2)],
    ]);
    const evalResult = compareBaselineReports({ prior: makePassingReport(), current });
    expect([evalResult.passed, evalResult.checkedCount, evalResult.issues]).toEqual([true, 3, []]);
  });

  it("ignores prior self-entry without comparing baseline-report-comparison to itself", () => {
    const prior = buildVerifyReport(
      [...SYNTHETIC_CHECKS, { id: BASELINE_COMPARISON_CHECK_ID, required: true }],
      [...SYNTHETIC_RESULTS, pass(BASELINE_COMPARISON_CHECK_ID, 4)],
    );
    const evalResult = compareBaselineReports({ prior, current: makePassingReport() });
    expect([evalResult.passed, evalResult.checkedCount]).toEqual([true, 3]);
  });

  it("passes optional-only reports with shared passing checks and counts only compared checks", () => {
    const prior = makeReport([
      [false, pass("optional-alpha", 2)],
      [false, pass("optional-beta", 1)],
      [false, unsup("optional-unsupported")],
    ]);
    const current = makeReport([
      [false, pass("optional-alpha", 3)],
      [false, pass("optional-gamma", 5)],
      [false, unsup("optional-unsupported")],
    ]);
    const evalResult = compareBaselineReports({ prior, current });
    expect([evalResult.passed, evalResult.checkedCount, evalResult.issues]).toEqual([true, 1, []]);
  });

  it("preserves optional omissions with required coverage and counts shared passing optionals", () => {
    const prior = makeReport([
      [true, pass("declared-tables-and-grants", 4)],
      [false, pass("optional-alpha", 2)],
      [false, unsup("optional-unsupported")],
    ]);
    const omitted = compareBaselineReports({
      prior,
      current: makeReport([[true, pass("declared-tables-and-grants", 4)]]),
    });
    expect([omitted.passed, omitted.checkedCount, omitted.issues]).toEqual([true, 1, []]);

    const mixed = compareBaselineReports({
      prior,
      current: makeReport([
        [true, pass("declared-tables-and-grants", 4)],
        [false, pass("optional-alpha", 2)],
        [false, unsup("optional-unsupported")],
      ]),
    });
    expect([mixed.passed, mixed.checkedCount, mixed.issues]).toEqual([true, 2, []]);
  });
});

describe("baseline-report-comparison adapter (deliberately broken)", () => {
  it("fails closed on missing required check coverage", async () => {
    const prior = makePassingReport();
    const current = buildVerifyReport(
      SYNTHETIC_CHECKS.filter((c) => c.id !== "role-scoped-reads-and-writes"),
      SYNTHETIC_RESULTS.filter((r) => r.id !== "role-scoped-reads-and-writes"),
    );
    const evalResult = compareBaselineReports({ prior, current });
    expect(evalResult.passed).toBe(false);
    expect(evalResult.issues).toEqual(["missing_required_check"]);
    expect(evalResult.result).toEqual({
      id: BASELINE_COMPARISON_CHECK_ID,
      status: "failed",
      reasonCode: "baseline_mismatch",
      checkedCount: 3,
      violationCount: 1,
    });
    const verified = await runVerify(prior, current, "human");
    expect(verified.exitCode).toBe(1);
    expect(verified.report.verdict).toBe("failed");
  });

  it("fails closed on downgraded required flag, regressed status, and regressed checkedCount", () => {
    const prior = makePassingReport();
    const downgraded = makeReport([
      [true, pass("declared-tables-and-grants", 2)],
      [false, pass("role-scoped-reads-and-writes", 3)],
      [true, exempt("queue-propagation")],
      [false, unsup("ownership-cleanup")],
    ]);
    const evalResult = compareBaselineReports({ prior, current: downgraded });
    expect([evalResult.passed, evalResult.violationCount, evalResult.issues]).toEqual([
      false,
      2,
      ["regressed_checked_count", "downgraded_required_check"],
    ]);

    const regressed = makePassingReport(SYNTHETIC_CHECKS, [
      exempt("declared-tables-and-grants"),
      pass("role-scoped-reads-and-writes", 3),
      exempt("queue-propagation"),
      unsup("ownership-cleanup"),
    ]);
    expect(issuesOf(prior, regressed)).toEqual(["regressed_required_status"]);
  });

  it("rejects self-comparison by shared reference or baseline entry in current", () => {
    const report = makePassingReport();
    expect(issuesOf(report, report)).toEqual(["self_comparison"]);
    expect(issuesOf(report, { ...report })).toEqual(["self_comparison"]);
    const currentWithSelf = buildVerifyReport(
      [...SYNTHETIC_CHECKS, { id: BASELINE_COMPARISON_CHECK_ID, required: true }],
      [...SYNTHETIC_RESULTS, pass(BASELINE_COMPARISON_CHECK_ID, 4)],
    );
    expect(issuesOf(report, currentWithSelf)).toEqual(["self_comparison"]);
    const priorOnlySelf = makeReport([[true, pass(BASELINE_COMPARISON_CHECK_ID, 1)]]);
    expect(issuesOf(priorOnlySelf, report)).toEqual(["empty_prior_coverage"]);
  });

  it("fails closed on empty, incomplete, failed, or duplicate check data", () => {
    const valid = makePassingReport();
    const empty = buildVerifyReport([], []);
    expect(issuesOf(empty, valid)).toEqual(["empty_prior_coverage"]);
    expect(issuesOf(valid, empty)).toEqual(["empty_current_coverage"]);
    const incompleteCurrent = buildVerifyReport(SYNTHETIC_CHECKS, [
      pass("declared-tables-and-grants", 4),
    ]);
    expect(issuesOf(valid, incompleteCurrent)).toEqual(["incomplete_current_report"]);
    const failedPrior = makePassingReport(SYNTHETIC_CHECKS, [
      {
        id: "declared-tables-and-grants",
        status: "failed",
        reasonCode: "invalid_check_result",
        checkedCount: 0,
        violationCount: 1,
      },
      pass("role-scoped-reads-and-writes", 3),
      exempt("queue-propagation"),
      unsup("ownership-cleanup"),
    ]);
    expect(issuesOf(failedPrior, valid)).toEqual(["incomplete_prior_report"]);
    const dupPrior = { ...valid, checks: [...valid.checks, valid.checks[0]] };
    expect(issuesOf(dupPrior, valid)).toContain("duplicate_prior_check");
  });

  it("fails closed on disjoint optional-only reports and mixed coverage without shared passes", async () => {
    const priorOptA = makeReport([[false, pass("optional-a", 1)]]);
    const currentOptB = makeReport([[false, pass("optional-b", 1)]]);
    const disjoint = compareBaselineReports({ prior: priorOptA, current: currentOptB });
    expect(disjoint.passed).toBe(false);
    expect(disjoint.checkedCount).toBe(0);
    expect(disjoint.issues).toEqual(["no_shared_passing_check"]);
    expect(disjoint.result).toEqual({
      id: BASELINE_COMPARISON_CHECK_ID,
      status: "failed",
      reasonCode: "baseline_mismatch",
      checkedCount: 0,
      violationCount: 1,
    });
    const verified = await runVerify(priorOptA, currentOptB, "json");
    expect(verified.exitCode).toBe(1);
    expect(verified.report.verdict).toBe("failed");

    const mixedNoSharedPass = compareBaselineReports({
      prior: makeReport([
        [true, exempt("queue-propagation")],
        [false, pass("optional-a", 2)],
      ]),
      current: makeReport([
        [true, exempt("queue-propagation")],
        [false, pass("optional-b", 2)],
      ]),
    });
    expect(mixedNoSharedPass.checkedCount).toBe(1);
    expect(mixedNoSharedPass.issues).toEqual(["no_shared_passing_check"]);

    const regressedOpt = compareBaselineReports({
      prior: makeReport([[false, pass("optional-a", 2)]]),
      current: makeReport([[false, pass("optional-a", 1)]]),
    });
    expect(regressedOpt.checkedCount).toBe(1);
    expect(regressedOpt.issues).toEqual(["regressed_checked_count"]);
  });

  it("fails closed on malformed reports and never leaks raw input in diagnostics", async () => {
    const valid = makePassingReport();
    const malformedPrior = {
      ...valid,
      checks: [
        {
          id: "postgres://admin:s3cr3t-baseline-token@prod.internal/db",
          required: true,
          status: "invented_status",
          reasonCode: "Bearer sk-live-raw-payload",
          checkedCount: -5,
          violationCount: 0,
        },
      ],
    };
    const evalResult = compareBaselineReports({ prior: malformedPrior, current: valid });
    expect(evalResult.passed).toBe(false);
    expect(evalResult.issues).toEqual(["malformed_prior_report"]);

    const forged = {
      ...valid,
      checks: [
        {
          id: "declared-tables-and-grants",
          required: true,
          status: "failed",
          reasonCode: "isolation_violation",
          checkedCount: 4,
          violationCount: 1,
        },
      ],
      counts: {
        ...valid.counts,
        registered: 1,
        required: 1,
        passed: 0,
        failed: 1,
        exempted: 0,
        unsupported: 0,
      },
    };
    expect(issuesOf(valid, forged)).toEqual(["malformed_current_report"]);
    expect(issuesOf(null, undefined)).toEqual([
      "malformed_prior_report",
      "malformed_current_report",
    ]);

    const human = await runVerify(malformedPrior, valid, "human");
    const json = await runVerify(malformedPrior, valid, "json");
    expect(human.exitCode).toBe(1);
    for (const payload of [JSON.stringify(evalResult), human.output, json.output]) {
      expect(payload).not.toContain("s3cr3t-baseline-token");
      expect(payload).not.toContain("sk-live-raw-payload");
    }
  });
});
