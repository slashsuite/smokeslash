import { describe, expect, it } from "vitest";
import { executeVerify } from "../src/verify/command.ts";
import { buildVerifyReport } from "../src/verify/model.ts";
import { renderVerifyHuman, renderVerifyJson } from "../src/verify/render.ts";
import { createAdapterRunner, type VerifyRunner } from "../src/verify/runner.ts";
import type { RegisteredCheck } from "../src/verify/types.ts";

describe("verify runtime validation", () => {
  it.each([{}, { checkedCount: 0 }])("rejects a pass without positive coverage %j", (counts) => {
    const id = "ownership-cleanup";
    const report = buildVerifyReport(
      [{ id, required: true }],
      [{ id, status: "passed", ...counts }],
    );
    expect(report.exitCode).toBe(1);
  });

  it("fails closed on unknown status and malformed reasonCode without leaking values in both formats", () => {
    const unknownReport = buildVerifyReport(
      [
        { id: "declared-tables-and-grants", required: true },
        { id: "role-scoped-reads-and-writes", required: true },
      ],
      [
        { id: "declared-tables-and-grants", status: "passed", checkedCount: 2 },
        {
          id: "role-scoped-reads-and-writes",
          // @ts-expect-error: runtime validation test for unknown status
          status: "synthetic-unknown-status",
        },
      ],
    );

    expect(unknownReport.verdict).toBe("failed");
    expect(unknownReport.exitCode).toBe(1);
    expect(unknownReport.counts.passed).toBe(1);
    expect(unknownReport.counts.failed).toBe(1);
    expect(unknownReport.checks[1]).toEqual({
      id: "role-scoped-reads-and-writes",
      required: true,
      status: "failed",
      reasonCode: "invalid_check_result",
      checkedCount: 0,
      violationCount: 0,
    });

    const unknownHuman = renderVerifyHuman(unknownReport);
    const unknownJson = renderVerifyJson(unknownReport);
    expect(unknownHuman).toContain("smokeslash verify: FAILED (exit 1)");
    expect(unknownHuman).toContain("reason=invalid_check_result");
    expect(unknownHuman).not.toContain("synthetic-unknown-status");
    expect(unknownJson).not.toContain("synthetic-unknown-status");

    const privateReasonReport = buildVerifyReport(
      [{ id: "declared-tables-and-grants", required: true }],
      [
        {
          id: "declared-tables-and-grants",
          status: "failed",
          // @ts-expect-error: runtime validation test for malformed reasonCode
          reasonCode: "synthetic-private-value",
          checkedCount: 3,
          violationCount: 1,
        },
      ],
    );

    expect(privateReasonReport.verdict).toBe("failed");
    expect(privateReasonReport.exitCode).toBe(1);
    expect(privateReasonReport.checks[0]).toEqual({
      id: "declared-tables-and-grants",
      required: true,
      status: "failed",
      reasonCode: "invalid_check_result",
      checkedCount: 0,
      violationCount: 0,
    });

    const reasonHuman = renderVerifyHuman(privateReasonReport);
    const reasonJson = renderVerifyJson(privateReasonReport);
    expect(reasonHuman).toContain("reason=invalid_check_result");
    expect(reasonHuman).not.toContain("synthetic-private-value");
    expect(reasonJson).not.toContain("synthetic-private-value");
  });

  it("rejects cross-category reasonCodes and malformed result entries in both formats", () => {
    const checks: readonly RegisteredCheck[] = [
      { id: "declared-tables-and-grants", required: true },
      { id: "role-scoped-reads-and-writes", required: true },
      { id: "queue-propagation", required: false },
      { id: "ownership-cleanup", required: false },
    ];
    const report = buildVerifyReport(checks, [
      {
        id: "declared-tables-and-grants",
        status: "passed",
        // @ts-expect-error: runtime validation test for unexpected reasonCode on passed
        reasonCode: "synthetic-private-passed",
      },
      {
        id: "role-scoped-reads-and-writes",
        status: "exempted",
        // @ts-expect-error: runtime validation test for cross-category reasonCode
        reasonCode: "isolation_violation",
      },
      {
        id: "queue-propagation",
        status: "unconfigured",
        // @ts-expect-error: runtime validation test for malformed unconfigured reasonCode
        reasonCode: "synthetic-private-unconfigured",
      },
      {
        id: "ownership-cleanup",
        status: "unsupported",
        // @ts-expect-error: runtime validation test for empty unsupported reasonCode
        reasonCode: "",
      },
      // @ts-expect-error: runtime validation test for null result entry
      null,
      // @ts-expect-error: runtime validation test for primitive result entry
      "synthetic-private-string",
    ]);

    expect(report.verdict).toBe("failed");
    expect(report.exitCode).toBe(1);
    expect(report.counts.failed).toBe(4);
    expect(report.counts.unregistered).toBe(2);
    for (const entry of report.checks) {
      expect(entry.status).toBe("failed");
      expect(entry.reasonCode).toBe("invalid_check_result");
    }

    const human = renderVerifyHuman(report);
    const json = renderVerifyJson(report);
    for (const secret of [
      "synthetic-private-passed",
      "synthetic-private-unconfigured",
      "synthetic-private-string",
    ]) {
      expect(human).not.toContain(secret);
      expect(json).not.toContain(secret);
    }
  });

  it("fails closed on mismatched adapter IDs and malformed adapter outputs in both formats", async () => {
    const runner = createAdapterRunner([
      {
        check: { id: "declared-tables-and-grants", required: true },
        run: () => ({
          id: "role-scoped-reads-and-writes",
          status: "passed",
          checkedCount: 5,
        }),
      },
      {
        check: { id: "role-scoped-reads-and-writes", required: true },
        run: () => ({
          id: "synthetic-private-adapter-id",
          status: "passed",
          checkedCount: 1,
        }),
      },
      {
        check: { id: "queue-propagation", required: false },
        // @ts-expect-error: runtime validation test for malformed adapter reasonCode
        run: () => ({
          id: "queue-propagation",
          status: "failed",
          reasonCode: "synthetic-private-reason",
        }),
      },
    ]);

    const [humanResult, jsonResult] = await Promise.all([
      executeVerify(runner, "human"),
      executeVerify(runner, "json"),
    ]);

    expect(humanResult.exitCode).toBe(1);
    expect(jsonResult.exitCode).toBe(1);
    expect(humanResult.report.verdict).toBe("failed");
    expect(humanResult.report.counts.failed).toBe(3);
    expect(humanResult.report.counts.passed).toBe(0);
    expect(humanResult.report.counts.unregistered).toBe(0);
    for (const entry of humanResult.report.checks) {
      expect(entry.status).toBe("failed");
      expect(entry.reasonCode).toBe("invalid_check_result");
    }

    for (const output of [humanResult.output, jsonResult.output]) {
      expect(output).not.toContain("synthetic-private-adapter-id");
      expect(output).not.toContain("synthetic-private-reason");
    }
    expect(humanResult.output).toContain("smokeslash verify: FAILED (exit 1)");
    expect(JSON.parse(jsonResult.output)).toMatchObject({
      verdict: "failed",
      exitCode: 1,
      counts: { failed: 3, passed: 0, unregistered: 0 },
    });
  });

  it("handles invalid runner metadata and malformed runner returns safely in both formats", async () => {
    const invalidIdRunner: VerifyRunner = {
      registeredChecks: [{ id: "postgres://u:synthetic-secret@db.internal/app", required: true }],
      run: () => [],
    };
    const throwingMetadataRunner: VerifyRunner = {
      get registeredChecks(): readonly RegisteredCheck[] {
        throw new Error("synthetic-metadata-secret");
      },
      run: () => [],
    };
    const nonArrayResultsRunner: VerifyRunner = {
      registeredChecks: [{ id: "ownership-cleanup", required: true }],
      // @ts-expect-error: runtime validation test for non-array runner return
      run: () => "synthetic-private-payload",
    };
    const emptyThrowingRunner: VerifyRunner = {
      registeredChecks: [],
      run: () => Promise.reject(new Error("synthetic-empty-secret")),
    };
    // @ts-expect-error: runtime validation test for null adapter entry
    const invalidAdapterRunner = createAdapterRunner([null]);

    const runners: readonly VerifyRunner[] = [
      invalidIdRunner,
      throwingMetadataRunner,
      nonArrayResultsRunner,
      emptyThrowingRunner,
      invalidAdapterRunner,
      // @ts-expect-error: runtime validation test for null runner
      null,
    ];

    const results = await Promise.all(
      runners.map(async (runner) => ({
        human: await executeVerify(runner, "human"),
        json: await executeVerify(runner, "json"),
      })),
    );

    for (const { human, json } of results) {
      expect(human.exitCode).toBe(1);
      expect(json.exitCode).toBe(1);
      expect(human.report.verdict).toBe("failed");
      expect(json.report.verdict).toBe("failed");
      expect(human.output).toContain("smokeslash verify: FAILED (exit 1)");
      expect(JSON.parse(json.output)).toMatchObject({
        verdict: "failed",
        exitCode: 1,
      });
      for (const output of [human.output, json.output]) {
        expect(output).not.toContain("synthetic-secret");
        expect(output).not.toContain("synthetic-metadata-secret");
        expect(output).not.toContain("synthetic-private-payload");
        expect(output).not.toContain("synthetic-empty-secret");
      }
    }
  });
});
