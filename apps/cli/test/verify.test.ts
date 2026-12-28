import { describe, expect, it } from "vitest";
import { executeVerify } from "../src/verify/command.ts";
import { buildVerifyReport } from "../src/verify/model.ts";
import { renderVerifyHuman, renderVerifyJson } from "../src/verify/render.ts";
import { createAdapterRunner, type VerifyRunner } from "../src/verify/runner.ts";
import type { RegisteredCheck, VerifyCheckResult } from "../src/verify/types.ts";

const SYNTHETIC_CHECKS: readonly RegisteredCheck[] = [
  { id: "declared-tables-and-grants", required: true },
  { id: "role-scoped-reads-and-writes", required: true },
  { id: "queue-propagation", required: false },
];

describe("buildVerifyReport", () => {
  it("passes when required checks pass or are explicitly exempted and coverage is non-empty", () => {
    const results: readonly VerifyCheckResult[] = [
      { id: "declared-tables-and-grants", status: "passed", checkedCount: 5 },
      {
        id: "role-scoped-reads-and-writes",
        status: "exempted",
        reasonCode: "explicitly_exempted_by_policy",
      },
      { id: "queue-propagation", status: "unsupported", reasonCode: "capability_unsupported" },
    ];

    const report = buildVerifyReport(SYNTHETIC_CHECKS, results);
    expect(report.verdict).toBe("passed");
    expect(report.exitCode).toBe(0);
    expect(report.counts).toEqual({
      registered: 3,
      required: 2,
      passed: 1,
      failed: 0,
      exempted: 1,
      unconfigured: 0,
      unsupported: 1,
      missing: 0,
      incompleteRequired: 0,
      unregistered: 0,
      duplicate: 0,
    });
  });

  it("never passes on empty registered checks", () => {
    const report = buildVerifyReport([], []);
    expect(report.verdict).toBe("incomplete");
    expect(report.exitCode).toBe(1);
    expect(report.counts.registered).toBe(0);
    expect(renderVerifyHuman(report)).toContain("(none - empty coverage cannot pass)");
  });

  it("never passes when all checks are exempted and zero checks passed", () => {
    const report = buildVerifyReport(
      [{ id: "declared-tables-and-grants", required: true }],
      [
        {
          id: "declared-tables-and-grants",
          status: "exempted",
          reasonCode: "explicitly_exempted_by_policy",
        },
      ],
    );
    expect(report.verdict).toBe("incomplete");
    expect(report.exitCode).toBe(1);
    expect(report.counts.passed).toBe(0);
    expect(report.counts.exempted).toBe(1);
  });

  it("never passes when a required check is missing, unconfigured, or unsupported", () => {
    const missingReport = buildVerifyReport(SYNTHETIC_CHECKS, [
      { id: "declared-tables-and-grants", status: "passed", checkedCount: 2 },
    ]);
    expect(missingReport.verdict).toBe("incomplete");
    expect(missingReport.exitCode).toBe(1);
    expect(missingReport.counts.missing).toBe(2);
    expect(missingReport.counts.incompleteRequired).toBe(1);
    expect(missingReport.checks[1]).toEqual({
      id: "role-scoped-reads-and-writes",
      required: true,
      status: "missing",
      reasonCode: "missing_check_result",
      checkedCount: 0,
      violationCount: 0,
    });

    const unsupportedReport = buildVerifyReport(SYNTHETIC_CHECKS, [
      { id: "declared-tables-and-grants", status: "passed", checkedCount: 2 },
      {
        id: "role-scoped-reads-and-writes",
        status: "unsupported",
        reasonCode: "runtime_unsupported",
      },
      { id: "queue-propagation", status: "unconfigured", reasonCode: "target_not_configured" },
    ]);
    expect(unsupportedReport.verdict).toBe("incomplete");
    expect(unsupportedReport.exitCode).toBe(1);
    expect(unsupportedReport.counts.incompleteRequired).toBe(1);
  });

  it("fails on failed checks including optional checks and preserves safe counts", () => {
    const report = buildVerifyReport(SYNTHETIC_CHECKS, [
      { id: "declared-tables-and-grants", status: "passed", checkedCount: 3 },
      { id: "role-scoped-reads-and-writes", status: "passed", checkedCount: 4 },
      {
        id: "queue-propagation",
        status: "failed",
        reasonCode: "queue_propagation_failure",
        checkedCount: 2,
        violationCount: 1,
      },
    ]);
    expect(report.verdict).toBe("failed");
    expect(report.exitCode).toBe(1);
    expect(report.counts.failed).toBe(1);
    expect(report.checks[2]?.violationCount).toBe(1);

    const human = renderVerifyHuman(report);
    expect(human).toContain("smokeslash verify: FAILED (exit 1)");
    expect(human).toContain(
      "queue-propagation [optional] failed (reason=queue_propagation_failure, checked=2, violations=1)",
    );
  });

  it("rejects unsafe counts and converts them to invalid_safe_count failures", () => {
    const report = buildVerifyReport(
      [
        { id: "declared-tables-and-grants", required: true },
        { id: "role-scoped-reads-and-writes", required: true },
      ],
      [
        { id: "declared-tables-and-grants", status: "passed", checkedCount: -3 },
        {
          id: "role-scoped-reads-and-writes",
          status: "failed",
          reasonCode: "isolation_violation",
          checkedCount: 1.5,
          violationCount: Number.POSITIVE_INFINITY,
        },
      ],
    );
    expect(report.verdict).toBe("failed");
    expect(report.exitCode).toBe(1);
    expect(report.counts.failed).toBe(2);
    expect(report.checks[0]?.reasonCode).toBe("invalid_safe_count");
    expect(report.checks[0]?.checkedCount).toBe(0);
    expect(report.checks[1]?.reasonCode).toBe("invalid_safe_count");
    expect(report.checks[1]?.violationCount).toBe(0);
  });

  it("fails on duplicate or unregistered check results without echoing unregistered ids", () => {
    const secretLikeId = "postgres://admin:top-secret-password@db.internal/prod";
    const report = buildVerifyReport(
      [{ id: "declared-tables-and-grants", required: true }],
      [
        { id: "declared-tables-and-grants", status: "passed", checkedCount: 1 },
        { id: "declared-tables-and-grants", status: "passed", checkedCount: 1 },
        { id: secretLikeId, status: "passed", checkedCount: 9 },
      ],
    );
    expect(report.verdict).toBe("failed");
    expect(report.exitCode).toBe(1);
    expect(report.counts.duplicate).toBe(1);
    expect(report.counts.unregistered).toBe(1);
    expect(report.checks[0]?.reasonCode).toBe("duplicate_check_result");

    const human = renderVerifyHuman(report);
    const json = renderVerifyJson(report);
    expect(human).not.toContain("top-secret-password");
    expect(json).not.toContain("top-secret-password");
    expect(human).toContain("unregistered=1");
    expect(human).toContain("duplicate=1");
  });

  it("rejects invalid or duplicate registered check identifiers", () => {
    expect(() =>
      buildVerifyReport([{ id: "postgres://user:pass@host/db", required: true }], []),
    ).toThrow(TypeError);
    expect(() =>
      buildVerifyReport(
        [
          { id: "ownership-cleanup", required: true },
          { id: "ownership-cleanup", required: false },
        ],
        [],
      ),
    ).toThrow(TypeError);
  });
});

describe("executeVerify and createAdapterRunner", () => {
  it("catches thrown adapter errors without leaking credentials or diagnostic strings", async () => {
    const runner = createAdapterRunner([
      {
        check: { id: "declared-tables-and-grants", required: true },
        run: () => {
          throw new Error("fatal: password authentication failed for postgres://u:s3cr3t@prod/db");
        },
      },
    ]);

    const humanResult = await executeVerify(runner, "human");
    const jsonResult = await executeVerify(runner, "json");

    expect(humanResult.exitCode).toBe(1);
    expect(humanResult.report.verdict).toBe("failed");
    expect(humanResult.report.checks[0]?.reasonCode).toBe("check_execution_error");
    expect(humanResult.output).not.toContain("s3cr3t");
    expect(humanResult.output).not.toContain("authentication failed");
    expect(jsonResult.output).not.toContain("s3cr3t");
    expect(jsonResult.output).not.toContain("authentication failed");
  });

  it("catches runner-level rejections safely", async () => {
    const failingRunner: VerifyRunner = {
      registeredChecks: [{ id: "ownership-cleanup", required: true }],
      run: () => Promise.reject(new Error("Bearer sk-live-secret-token")),
    };

    const result = await executeVerify(failingRunner, "json");
    expect(result.exitCode).toBe(1);
    expect(result.report.verdict).toBe("failed");
    expect(result.report.checks[0]?.reasonCode).toBe("check_execution_error");
    expect(result.output).not.toContain("sk-live-secret-token");
  });
});
