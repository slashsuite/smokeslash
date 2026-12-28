type VerifyFailureReasonCode =
  | "isolation_violation"
  | "grant_violation"
  | "ownership_violation"
  | "baseline_mismatch"
  | "receipt_mismatch"
  | "queue_propagation_failure"
  | "invalid_safe_count"
  | "invalid_check_result"
  | "duplicate_check_result"
  | "unregistered_check_result"
  | "check_execution_error";

type VerifyExemptionReasonCode = "explicitly_exempted_by_policy" | "not_applicable_to_target";

type VerifyUnconfiguredReasonCode =
  | "adapter_not_configured"
  | "target_not_configured"
  | "fixture_not_configured";

type VerifyUnsupportedReasonCode = "runtime_unsupported" | "capability_unsupported";

type VerifyMissingReasonCode = "missing_check_result";

export const VERIFY_FAILURE_REASON_CODES: readonly VerifyFailureReasonCode[] = [
  "isolation_violation",
  "grant_violation",
  "ownership_violation",
  "baseline_mismatch",
  "receipt_mismatch",
  "queue_propagation_failure",
  "invalid_safe_count",
  "invalid_check_result",
  "duplicate_check_result",
  "unregistered_check_result",
  "check_execution_error",
];

export const VERIFY_EXEMPTION_REASON_CODES: readonly VerifyExemptionReasonCode[] = [
  "explicitly_exempted_by_policy",
  "not_applicable_to_target",
];

export const VERIFY_UNCONFIGURED_REASON_CODES: readonly VerifyUnconfiguredReasonCode[] = [
  "adapter_not_configured",
  "target_not_configured",
  "fixture_not_configured",
];

export const VERIFY_UNSUPPORTED_REASON_CODES: readonly VerifyUnsupportedReasonCode[] = [
  "runtime_unsupported",
  "capability_unsupported",
];

export const VERIFY_SCOPE_BOUNDARY: VerifyScopeBoundary = {
  registeredChecksOnly: true,
  impliesArbitraryNetworkIsolation: false,
  impliesDownstreamDataIsolation: false,
};

type VerifyReasonCode =
  | VerifyFailureReasonCode
  | VerifyExemptionReasonCode
  | VerifyUnconfiguredReasonCode
  | VerifyUnsupportedReasonCode
  | VerifyMissingReasonCode;

export interface RegisteredCheck {
  readonly id: string;
  readonly required: boolean;
}

export type VerifyCheckResult =
  | {
      readonly id: string;
      readonly status: "passed";
      readonly checkedCount?: number;
    }
  | {
      readonly id: string;
      readonly status: "failed";
      readonly reasonCode: VerifyFailureReasonCode;
      readonly checkedCount?: number;
      readonly violationCount?: number;
    }
  | {
      readonly id: string;
      readonly status: "exempted";
      readonly reasonCode: VerifyExemptionReasonCode;
    }
  | {
      readonly id: string;
      readonly status: "unconfigured";
      readonly reasonCode: VerifyUnconfiguredReasonCode;
    }
  | {
      readonly id: string;
      readonly status: "unsupported";
      readonly reasonCode: VerifyUnsupportedReasonCode;
    };

export type VerifyReportStatus =
  | "passed"
  | "failed"
  | "exempted"
  | "unconfigured"
  | "unsupported"
  | "missing";

export type VerifyVerdict = "passed" | "failed" | "incomplete";

export interface VerifyCheckEntry {
  readonly exemptionBlocked?: true;
  readonly id: string;
  readonly required: boolean;
  readonly status: VerifyReportStatus;
  readonly reasonCode: VerifyReasonCode | null;
  readonly checkedCount: number;
  readonly violationCount: number;
}

export interface VerifyCounts {
  readonly registered: number;
  readonly required: number;
  readonly passed: number;
  readonly failed: number;
  readonly exempted: number;
  readonly unconfigured: number;
  readonly unsupported: number;
  readonly missing: number;
  readonly incompleteRequired: number;
  readonly unregistered: number;
  readonly duplicate: number;
}

export interface VerifyScopeBoundary {
  readonly registeredChecksOnly: true;
  readonly impliesArbitraryNetworkIsolation: false;
  readonly impliesDownstreamDataIsolation: false;
}

export interface VerifyReport {
  readonly schemaVersion: 1;
  readonly verdict: VerifyVerdict;
  readonly exitCode: 0 | 1;
  readonly counts: VerifyCounts;
  readonly checks: readonly VerifyCheckEntry[];
  readonly scope: VerifyScopeBoundary;
}
