import {
  VERIFY_EXEMPTION_REASON_CODES,
  VERIFY_FAILURE_REASON_CODES,
  VERIFY_UNCONFIGURED_REASON_CODES,
  VERIFY_UNSUPPORTED_REASON_CODES,
  type RegisteredCheck,
  type VerifyCheckResult,
} from "./types.ts";

const CHECK_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const MAX_CHECK_ID_LENGTH = 64;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isValidCheckId(id: unknown): id is string {
  return (
    typeof id === "string" &&
    id.length > 0 &&
    id.length <= MAX_CHECK_ID_LENGTH &&
    CHECK_ID_PATTERN.test(id)
  );
}

function parseSafeCount(value: unknown): { valid: boolean; count: number } {
  if (value === undefined) return { valid: true, count: 0 };
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return { valid: true, count: value };
  }
  return { valid: false, count: 0 };
}

function matchReasonCode<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  if (typeof value !== "string") return null;
  for (const code of allowed) {
    if (code === value) return code;
  }
  return null;
}

function invalidResult(id: string): VerifyCheckResult {
  return { id, status: "failed", reasonCode: "invalid_check_result" };
}

function invalidSafeCountResult(id: string): VerifyCheckResult {
  return { id, status: "failed", reasonCode: "invalid_safe_count" };
}

function normalizePassedResult(id: string, raw: Record<string, unknown>): VerifyCheckResult {
  if (raw.reasonCode !== undefined || raw.violationCount !== undefined) {
    return invalidResult(id);
  }
  const checked = parseSafeCount(raw.checkedCount);
  if (!checked.valid || checked.count === 0) return invalidSafeCountResult(id);
  return { id, status: "passed", checkedCount: checked.count };
}

function normalizeFailedResult(id: string, raw: Record<string, unknown>): VerifyCheckResult {
  const reasonCode = matchReasonCode(raw.reasonCode, VERIFY_FAILURE_REASON_CODES);
  if (reasonCode === null) return invalidResult(id);
  const checked = parseSafeCount(raw.checkedCount);
  const violations = parseSafeCount(raw.violationCount);
  if (!checked.valid || !violations.valid) return invalidSafeCountResult(id);
  return {
    id,
    status: "failed",
    reasonCode,
    checkedCount: checked.count,
    violationCount: violations.count,
  };
}

function normalizeNonCountResult(
  id: string,
  status: "exempted" | "unconfigured" | "unsupported",
  raw: Record<string, unknown>,
): VerifyCheckResult {
  if (raw.checkedCount !== undefined || raw.violationCount !== undefined) {
    return invalidResult(id);
  }
  if (status === "exempted") {
    const reasonCode = matchReasonCode(raw.reasonCode, VERIFY_EXEMPTION_REASON_CODES);
    return reasonCode === null ? invalidResult(id) : { id, status, reasonCode };
  }
  if (status === "unconfigured") {
    const reasonCode = matchReasonCode(raw.reasonCode, VERIFY_UNCONFIGURED_REASON_CODES);
    return reasonCode === null ? invalidResult(id) : { id, status, reasonCode };
  }
  const reasonCode = matchReasonCode(raw.reasonCode, VERIFY_UNSUPPORTED_REASON_CODES);
  return reasonCode === null ? invalidResult(id) : { id, status, reasonCode };
}

export function normalizeCheckResult(expectedId: string, raw: unknown): VerifyCheckResult {
  try {
    if (!isRecord(raw) || raw.id !== expectedId) {
      return invalidResult(expectedId);
    }
    const status = raw.status;
    if (status === "passed") return normalizePassedResult(expectedId, raw);
    if (status === "failed") return normalizeFailedResult(expectedId, raw);
    if (status === "exempted" || status === "unconfigured" || status === "unsupported") {
      return normalizeNonCountResult(expectedId, status, raw);
    }
    return invalidResult(expectedId);
  } catch {
    return invalidResult(expectedId);
  }
}

export function validateRegisteredChecks(registeredChecks: unknown): {
  checks: readonly RegisteredCheck[];
  byId: Map<string, RegisteredCheck>;
} {
  if (!Array.isArray(registeredChecks)) {
    throw new TypeError("Invalid registered checks");
  }
  const checks: RegisteredCheck[] = [];
  const byId = new Map<string, RegisteredCheck>();
  for (const rawCheck of registeredChecks) {
    if (!isRecord(rawCheck)) {
      throw new TypeError("Invalid registered check");
    }
    const id = rawCheck.id;
    const required = rawCheck.required;
    if (typeof id !== "string" || !isValidCheckId(id)) {
      throw new TypeError("Invalid registered check identifier");
    }
    if (typeof required !== "boolean") {
      throw new TypeError("Invalid registered check requirement");
    }
    if (byId.has(id)) {
      throw new TypeError("Duplicate registered check identifier");
    }
    const normalized: RegisteredCheck = { id, required };
    checks.push(normalized);
    byId.set(id, normalized);
  }
  return { checks, byId };
}
