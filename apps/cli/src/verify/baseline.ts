import type { VerifyCheckAdapter } from "./runner.ts";
import {
  VERIFY_EXEMPTION_REASON_CODES,
  VERIFY_FAILURE_REASON_CODES,
  VERIFY_SCOPE_BOUNDARY,
  VERIFY_UNCONFIGURED_REASON_CODES,
  VERIFY_UNSUPPORTED_REASON_CODES,
  type VerifyCheckResult,
  type VerifyReport,
  type VerifyReportStatus,
} from "./types.ts";

export const BASELINE_COMPARISON_CHECK_ID = "baseline-report-comparison";

const CHECK_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const MAX_CHECK_ID_LENGTH = 64;
const REPORT_STATUSES = new Set(
  "passed,failed,exempted,unconfigured,unsupported,missing".split(","),
);
const REASON_CODES_BY_STATUS: Readonly<Record<string, ReadonlySet<string>>> = {
  failed: new Set<string>(VERIFY_FAILURE_REASON_CODES),
  exempted: new Set<string>(VERIFY_EXEMPTION_REASON_CODES),
  unconfigured: new Set<string>(VERIFY_UNCONFIGURED_REASON_CODES),
  unsupported: new Set<string>(VERIFY_UNSUPPORTED_REASON_CODES),
  missing: new Set<string>(["missing_check_result"]),
};
const SCOPE_ENTRIES = Object.entries(VERIFY_SCOPE_BOUNDARY);

type BaselineIssueCode =
  | "self_comparison"
  | "malformed_prior_report"
  | "malformed_current_report"
  | "duplicate_prior_check"
  | "duplicate_current_check"
  | "empty_prior_coverage"
  | "empty_current_coverage"
  | "incomplete_prior_report"
  | "incomplete_current_report"
  | "no_shared_passing_check"
  | "missing_required_check"
  | "downgraded_required_check"
  | "regressed_required_status"
  | "regressed_checked_count";

export interface BaselineComparisonInput<TPrior = VerifyReport, TCurrent = VerifyReport> {
  readonly prior: TPrior;
  readonly current: TCurrent;
  readonly required?: boolean;
}

export interface BaselineComparisonEvaluation {
  readonly passed: boolean;
  readonly checkedCount: number;
  readonly violationCount: number;
  readonly issues: readonly BaselineIssueCode[];
  readonly result: VerifyCheckResult;
}

interface ValidatedCheck {
  readonly id: string;
  readonly required: boolean;
  readonly status: VerifyReportStatus;
  readonly checkedCount: number;
  readonly violationCount: number;
}

type ReportRole = "prior" | "current";

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isSafeCount = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isValidCheckId = (v: unknown): v is string =>
  typeof v === "string" &&
  v.length > 0 &&
  v.length <= MAX_CHECK_ID_LENGTH &&
  CHECK_ID_PATTERN.test(v);
const isReportStatus = (v: unknown): v is VerifyReportStatus =>
  typeof v === "string" && REPORT_STATUSES.has(v);
const isIncompleteStatus = (status: VerifyReportStatus): boolean =>
  status === "unconfigured" || status === "unsupported" || status === "missing";
const roleIssue = (
  role: ReportRole,
  priorCode: BaselineIssueCode,
  currentCode: BaselineIssueCode,
): BaselineIssueCode => (role === "prior" ? priorCode : currentCode);
const isValidReason = (status: VerifyReportStatus, reasonCode: unknown): boolean =>
  status === "passed"
    ? reasonCode === null
    : typeof reasonCode === "string" && (REASON_CODES_BY_STATUS[status]?.has(reasonCode) ?? false);
const isValidCounts = (status: VerifyReportStatus, checked: number, violations: number): boolean =>
  status === "passed"
    ? violations === 0
    : status === "failed" || (checked === 0 && violations === 0);
const isValidScope = (raw: unknown): boolean =>
  isRecord(raw) && SCOPE_ENTRIES.every(([key, value]) => raw[key] === value);

function parseCheckEntry(raw: unknown): ValidatedCheck | null {
  if (!isRecord(raw)) return null;
  const { id, required, status, reasonCode, checkedCount, violationCount } = raw;
  if (
    !isValidCheckId(id) ||
    typeof required !== "boolean" ||
    !isReportStatus(status) ||
    !isValidReason(status, reasonCode) ||
    !isSafeCount(checkedCount) ||
    !isSafeCount(violationCount) ||
    !isValidCounts(status, checkedCount, violationCount)
  ) {
    return null;
  }
  return { id, required, status, checkedCount, violationCount };
}

const COUNT_KEYS =
  "required,passed,failed,exempted,unconfigured,unsupported,missing,incompleteRequired".split(",");

function summarizeChecks(checks: readonly ValidatedCheck[]): Record<string, number> {
  const s: Record<string, number> = { registered: checks.length };
  for (const key of COUNT_KEYS) s[key] = 0;
  for (const e of checks) {
    if (e.required) s["required"] = (s["required"] ?? 0) + 1;
    s[e.status] = (s[e.status] ?? 0) + 1;
    if (e.required && isIncompleteStatus(e.status)) {
      s["incompleteRequired"] = (s["incompleteRequired"] ?? 0) + 1;
    }
  }
  return s;
}

function expectedVerdict(s: Record<string, number>, hasExtra: boolean): string {
  if ((s["failed"] ?? 0) > 0 || hasExtra) return "failed";
  const incomplete =
    (s["registered"] ?? 0) === 0 || (s["passed"] ?? 0) === 0 || (s["incompleteRequired"] ?? 0) > 0;
  return incomplete ? "incomplete" : "passed";
}

function validateCounts(rawCounts: unknown, checks: readonly ValidatedCheck[], verdict: unknown) {
  if (!isRecord(rawCounts)) return { valid: false, hasExtra: false };
  const expected = summarizeChecks(checks);
  for (const [key, value] of Object.entries(expected)) {
    if (rawCounts[key] !== value) return { valid: false, hasExtra: false };
  }
  const { unregistered, duplicate } = rawCounts;
  if (!isSafeCount(unregistered) || !isSafeCount(duplicate)) {
    return { valid: false, hasExtra: false };
  }
  const hasExtra = unregistered > 0 || duplicate > 0;
  return { valid: verdict === expectedVerdict(expected, hasExtra), hasExtra };
}

function isValidReportEnvelope(raw: unknown): raw is Record<string, unknown> {
  if (
    !isRecord(raw) ||
    raw["schemaVersion"] !== 1 ||
    !Array.isArray(raw["checks"]) ||
    !isValidScope(raw["scope"])
  ) {
    return false;
  }
  const { verdict, exitCode } = raw;
  return verdict === "passed"
    ? exitCode === 0
    : (verdict === "failed" || verdict === "incomplete") && exitCode === 1;
}

function indexValidatedChecks(rawChecks: readonly unknown[], role: ReportRole) {
  const parsed: ValidatedCheck[] = [];
  const seen = new Set<string>();
  const comparable = new Map<string, ValidatedCheck>();
  const issues: BaselineIssueCode[] = [];
  for (const item of rawChecks) {
    const entry = parseCheckEntry(item);
    if (entry === null) {
      issues.push(roleIssue(role, "malformed_prior_report", "malformed_current_report"));
      return { parsed, comparable, issues, malformed: true };
    }
    parsed.push(entry);
    if (seen.has(entry.id)) {
      issues.push(roleIssue(role, "duplicate_prior_check", "duplicate_current_check"));
      continue;
    }
    seen.add(entry.id);
    if (entry.id === BASELINE_COMPARISON_CHECK_ID) {
      if (role === "current") issues.push("self_comparison");
      continue;
    }
    comparable.set(entry.id, entry);
  }
  return { parsed, comparable, issues, malformed: false };
}

function completenessIssue(
  role: ReportRole,
  verdict: unknown,
  hasExtra: boolean,
  comparable: ReadonlyMap<string, ValidatedCheck>,
): BaselineIssueCode | null {
  if (comparable.size === 0)
    return roleIssue(role, "empty_prior_coverage", "empty_current_coverage");
  const hasPassed = Array.from(comparable.values()).some((e) => e.status === "passed");
  if (verdict !== "passed" || hasExtra || !hasPassed) {
    return roleIssue(role, "incomplete_prior_report", "incomplete_current_report");
  }
  return null;
}

function validateReport(raw: unknown, role: ReportRole) {
  const malformedCode = roleIssue(role, "malformed_prior_report", "malformed_current_report");
  const empty = new Map<string, ValidatedCheck>();
  if (!isValidReportEnvelope(raw)) return { checks: empty, issues: [malformedCode] };
  const indexed = indexValidatedChecks(Array.isArray(raw["checks"]) ? raw["checks"] : [], role);
  if (indexed.malformed) return { checks: empty, issues: indexed.issues };
  const countsCheck = validateCounts(raw["counts"], indexed.parsed, raw["verdict"]);
  if (!countsCheck.valid) return { checks: empty, issues: [...indexed.issues, malformedCode] };
  const issues = [...indexed.issues];
  const completeness = completenessIssue(
    role,
    raw["verdict"],
    countsCheck.hasExtra,
    indexed.comparable,
  );
  if (completeness !== null) issues.push(completeness);
  return { checks: indexed.comparable, issues };
}

function compareRequiredCheck(
  priorCheck: ValidatedCheck,
  currentCheck: ValidatedCheck | undefined,
): BaselineIssueCode | null {
  if (currentCheck === undefined) return "missing_required_check";
  if (!currentCheck.required) return "downgraded_required_check";
  if (priorCheck.status === "passed") {
    if (currentCheck.status !== "passed") return "regressed_required_status";
    return currentCheck.checkedCount < priorCheck.checkedCount ? "regressed_checked_count" : null;
  }
  if (
    priorCheck.status === "exempted" &&
    currentCheck.status !== "passed" &&
    currentCheck.status !== "exempted"
  ) {
    return "regressed_required_status";
  }
  return null;
}

function compareCheckPair(priorCheck: ValidatedCheck, currentCheck: ValidatedCheck | undefined) {
  const sharedPassed = priorCheck.status === "passed" && currentCheck?.status === "passed";
  if (priorCheck.required) {
    return { compared: true, sharedPassed, issue: compareRequiredCheck(priorCheck, currentCheck) };
  }
  if (!sharedPassed || currentCheck === undefined) {
    return { compared: false, sharedPassed: false, issue: null };
  }
  const issue: BaselineIssueCode | null =
    currentCheck.checkedCount < priorCheck.checkedCount ? "regressed_checked_count" : null;
  return { compared: true, sharedPassed: true, issue };
}

function buildEvaluation(
  checkedCount: number,
  issues: readonly BaselineIssueCode[],
): BaselineComparisonEvaluation {
  const passed = issues.length === 0;
  const result: VerifyCheckResult = passed
    ? { id: BASELINE_COMPARISON_CHECK_ID, status: "passed", checkedCount }
    : {
        id: BASELINE_COMPARISON_CHECK_ID,
        status: "failed",
        reasonCode: "baseline_mismatch",
        checkedCount,
        violationCount: issues.length,
      };
  return { passed, checkedCount, violationCount: issues.length, issues, result };
}

const isSameReportReference = (prior: unknown, current: unknown): boolean =>
  prior === current ||
  (isRecord(prior) &&
    isRecord(current) &&
    Array.isArray(prior["checks"]) &&
    prior["checks"] === current["checks"]);

export function compareBaselineReports(
  input: BaselineComparisonInput<unknown, unknown>,
): BaselineComparisonEvaluation {
  if (!isRecord(input))
    return buildEvaluation(0, ["malformed_prior_report", "malformed_current_report"]);
  if (isSameReportReference(input.prior, input.current))
    return buildEvaluation(0, ["self_comparison"]);
  const prior = validateReport(input.prior, "prior");
  const current = validateReport(input.current, "current");
  const preIssues = [...prior.issues, ...current.issues];
  if (preIssues.length > 0) return buildEvaluation(0, preIssues);

  const issues: BaselineIssueCode[] = [];
  let comparedCount = 0;
  let sharedPassingCount = 0;
  for (const priorCheck of prior.checks.values()) {
    const pair = compareCheckPair(priorCheck, current.checks.get(priorCheck.id));
    if (pair.compared) comparedCount += 1;
    if (pair.sharedPassed) sharedPassingCount += 1;
    if (pair.issue !== null) issues.push(pair.issue);
  }
  if (sharedPassingCount === 0) issues.push("no_shared_passing_check");
  return buildEvaluation(comparedCount, issues);
}

export function createBaselineComparisonAdapter(
  input: BaselineComparisonInput<unknown, unknown>,
): VerifyCheckAdapter {
  const required =
    isRecord(input) && typeof input["required"] === "boolean" ? input["required"] : true;
  return {
    check: { id: BASELINE_COMPARISON_CHECK_ID, required },
    run: () => compareBaselineReports(input).result,
  };
}
