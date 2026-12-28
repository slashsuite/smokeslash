import {
  VERIFY_SCOPE_BOUNDARY,
  type RegisteredCheck,
  type VerifyCheckEntry,
  type VerifyCheckResult,
  type VerifyCounts,
  type VerifyReport,
  type VerifyVerdict,
} from "./types.ts";
import { CHECK_IDS } from "./runner.ts";
import { isRecord, normalizeCheckResult, validateRegisteredChecks } from "./validate.ts";

function toCheckEntry(check: RegisteredCheck, rawResult: unknown): VerifyCheckEntry {
  const result = normalizeCheckResult(check.id, rawResult);

  if (result.status === "passed") {
    return {
      id: check.id,
      required: check.required,
      status: "passed",
      reasonCode: null,
      checkedCount: result.checkedCount ?? 0,
      violationCount: 0,
    };
  }

  if (result.status === "failed") {
    return {
      id: check.id,
      required: check.required,
      status: "failed",
      reasonCode: result.reasonCode,
      checkedCount: result.checkedCount ?? 0,
      violationCount: result.violationCount ?? 0,
    };
  }

  return {
    id: check.id,
    required: check.required,
    status: result.status,
    reasonCode: result.reasonCode,
    checkedCount: 0,
    violationCount: 0,
  };
}

function readResultId(result: unknown): string | null {
  try {
    if (!isRecord(result)) return null;
    return typeof result.id === "string" ? result.id : null;
  } catch {
    return null;
  }
}

function indexResults(
  registeredById: ReadonlyMap<string, RegisteredCheck>,
  results: readonly unknown[],
): {
  seen: Map<string, unknown>;
  duplicatedIds: Set<string>;
  unregistered: number;
  duplicate: number;
} {
  const seen = new Map<string, unknown>();
  const duplicatedIds = new Set<string>();
  let unregistered = 0;
  let duplicate = 0;

  for (const result of results) {
    const id = readResultId(result);
    if (id === null || !registeredById.has(id)) {
      unregistered += 1;
      continue;
    }
    if (seen.has(id)) {
      duplicate += 1;
      duplicatedIds.add(id);
      continue;
    }
    seen.set(id, result);
  }

  return { seen, duplicatedIds, unregistered, duplicate };
}

function buildEntryForCheck(
  check: RegisteredCheck,
  seen: ReadonlyMap<string, unknown>,
  duplicatedIds: ReadonlySet<string>,
): VerifyCheckEntry {
  if (duplicatedIds.has(check.id)) {
    return {
      id: check.id,
      required: check.required,
      status: "failed",
      reasonCode: "duplicate_check_result",
      checkedCount: 0,
      violationCount: 0,
    };
  }
  if (!seen.has(check.id)) {
    return {
      id: check.id,
      required: check.required,
      status: "missing",
      reasonCode: "missing_check_result",
      checkedCount: 0,
      violationCount: 0,
    };
  }
  return toCheckEntry(check, seen.get(check.id));
}

function isIncomplete(entry: VerifyCheckEntry): boolean {
  const { status } = entry;
  if (status === "exempted") return entry.exemptionBlocked === true;
  return status === "unconfigured" || status === "unsupported" || status === "missing";
}

function computeCounts(
  entries: readonly VerifyCheckEntry[],
  unregistered: number,
  duplicate: number,
): VerifyCounts {
  let required = 0;
  let passed = 0;
  let failed = 0;
  let exempted = 0;
  let unconfigured = 0;
  let unsupported = 0;
  let missing = 0;
  let incompleteRequired = 0;

  for (const entry of entries) {
    if (entry.required) required += 1;
    if (entry.status === "passed") passed += 1;
    else if (entry.status === "failed") failed += 1;
    else if (entry.status === "exempted") exempted += 1;
    else if (entry.status === "unconfigured") unconfigured += 1;
    else if (entry.status === "unsupported") unsupported += 1;
    else missing += 1;

    if (entry.required && isIncomplete(entry)) {
      incompleteRequired += 1;
    }
  }

  return {
    registered: entries.length,
    required,
    passed,
    failed,
    exempted,
    unconfigured,
    unsupported,
    missing,
    incompleteRequired,
    unregistered,
    duplicate,
  };
}

function computeVerdict(counts: VerifyCounts): VerifyVerdict {
  if (counts.failed > 0 || counts.unregistered > 0 || counts.duplicate > 0) {
    return "failed";
  }
  if (counts.registered === 0 || counts.passed === 0 || counts.incompleteRequired > 0) {
    return "incomplete";
  }
  return "passed";
}

export function buildVerifyReport(
  registeredChecks: readonly RegisteredCheck[],
  results: readonly VerifyCheckResult[],
  releaseExemptions?: ReadonlySet<string>,
): VerifyReport {
  const { checks: validChecks, byId: registeredById } = validateRegisteredChecks(registeredChecks);
  if (!Array.isArray(results)) {
    throw new TypeError("Invalid check results");
  }
  const { seen, duplicatedIds, unregistered, duplicate } = indexResults(registeredById, results);
  const coverage = releaseExemptions
    ? CHECK_IDS.map((id) => ({ id, required: true }))
    : validChecks;
  const checks = coverage.map((check): VerifyCheckEntry => {
    const entry = buildEntryForCheck(check, seen, duplicatedIds);
    if (entry.status === "exempted" && releaseExemptions && !releaseExemptions.has(entry.id)) {
      return { ...entry, exemptionBlocked: true };
    }
    return entry;
  });
  const counts = computeCounts(checks, unregistered, duplicate);
  const verdict = computeVerdict(counts);
  const exitCode: 0 | 1 = verdict === "passed" ? 0 : 1;

  return {
    schemaVersion: 1,
    verdict,
    exitCode,
    counts,
    checks,
    scope: VERIFY_SCOPE_BOUNDARY,
  };
}
