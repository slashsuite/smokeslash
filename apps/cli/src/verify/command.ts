import { buildVerifyReport } from "./model.ts";
import { renderVerifyHuman, renderVerifyJson, type VerifyRenderOptions } from "./render.ts";
import { createUnconfiguredRunner, type VerifyRunner } from "./runner.ts";
import { VERIFY_SCOPE_BOUNDARY, type RegisteredCheck, type VerifyReport } from "./types.ts";
import { isRecord, validateRegisteredChecks } from "./validate.ts";

export type VerifyFormat = "human" | "json";

export interface VerifyCommandResult {
  readonly report: VerifyReport;
  readonly output: string;
  readonly exitCode: 0 | 1;
}

function buildFailedRunnerReport(checks: readonly RegisteredCheck[]): VerifyReport {
  if (checks.length > 0) {
    return buildVerifyReport(
      checks,
      checks.map((check) => ({
        id: check.id,
        status: "failed",
        reasonCode: "check_execution_error",
      })),
    );
  }
  return {
    schemaVersion: 1,
    verdict: "failed",
    exitCode: 1,
    counts: {
      registered: 0,
      required: 0,
      passed: 0,
      failed: 0,
      exempted: 0,
      unconfigured: 0,
      unsupported: 0,
      missing: 0,
      incompleteRequired: 0,
      unregistered: 0,
      duplicate: 0,
    },
    checks: [],
    scope: VERIFY_SCOPE_BOUNDARY,
  };
}

function readValidRegisteredChecks(runner: unknown): readonly RegisteredCheck[] | null {
  try {
    if (!isRecord(runner)) return null;
    return validateRegisteredChecks(runner.registeredChecks).checks;
  } catch {
    return null;
  }
}

export async function executeVerify(
  runner: VerifyRunner = createUnconfiguredRunner(),
  format: VerifyFormat = "human",
  renderOptions?: VerifyRenderOptions,
): Promise<VerifyCommandResult> {
  const registeredChecks = readValidRegisteredChecks(runner);
  let report: VerifyReport;

  if (registeredChecks === null) {
    report = buildFailedRunnerReport([]);
  } else {
    try {
      if (typeof runner.run !== "function") {
        report = buildFailedRunnerReport(registeredChecks);
      } else {
        const results = await runner.run();
        report = buildVerifyReport(registeredChecks, results);
      }
    } catch {
      report = buildFailedRunnerReport(registeredChecks);
    }
  }

  const output =
    format === "json"
      ? renderVerifyJson(report, renderOptions)
      : renderVerifyHuman(report, renderOptions);
  return { report, output, exitCode: report.exitCode };
}
