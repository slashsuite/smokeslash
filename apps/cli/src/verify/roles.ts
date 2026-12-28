import { isRecord } from "./validate.ts";
import {
  appendCompleteness,
  collectValidCases,
  emptyRoleCounts,
  evaluateOutcome,
  type RoleEvalState,
} from "./roles-eval.ts";
import { isProbeFn, parseConfig, validatePre, type ParsedRoleConfig } from "./roles-parse.ts";
import type { VerifyCheckAdapter } from "./runner.ts";
import type { VerifyCheckResult } from "./types.ts";

export const ROLE_SCOPED_READS_AND_WRITES_CHECK_ID = "role-scoped-reads-and-writes";

export type RoleWorkspaceScope =
  | { readonly kind: "live" }
  | { readonly kind: "uat"; readonly workspaceId: string }
  | { readonly kind: "smoke"; readonly workspaceId: string; readonly runId: string };

export interface RegisteredRoleWorkspaces {
  readonly live: { readonly kind: "live" };
  readonly uat: { readonly kind: "uat"; readonly workspaceId: string };
  readonly smoke: { readonly kind: "smoke"; readonly workspaceId: string; readonly runId: string };
}

export type RoleOperation = "read" | "write";
export type RoleExpectedDecision = "allow" | "deny";
export type RoleProbeDecision = "allowed" | "denied";

export type RoleProbeRequest = Omit<RoleScopedProbeCase, "expected">;

export interface RoleScopedProbeCase {
  readonly id: string;
  readonly application: string;
  readonly actor: string;
  readonly role: string;
  readonly actorTenant: string;
  readonly actorScope: RoleWorkspaceScope;
  readonly targetTenant: string;
  readonly targetScope: RoleWorkspaceScope;
  readonly operation: RoleOperation;
  readonly expected: RoleExpectedDecision;
}

export interface RoleScopedProbeOutcome {
  readonly caseId: string;
  readonly operation: RoleOperation;
  readonly decision: RoleProbeDecision;
  readonly targetTenant: string;
  readonly targetScope: RoleWorkspaceScope;
  readonly mutated?: boolean;
}

export type RoleScopedProbe = (
  request: RoleProbeRequest,
) => RoleScopedProbeOutcome | Promise<RoleScopedProbeOutcome>;

export interface RoleScopedCheckInput<
  TWorkspaces = RegisteredRoleWorkspaces,
  TCases = readonly RoleScopedProbeCase[],
  TProbe = RoleScopedProbe,
> {
  readonly application: string;
  readonly tenant: string;
  readonly workspaces: TWorkspaces;
  readonly cases: TCases;
  readonly probe: TProbe;
  readonly required?: boolean;
}

export type RoleScopedIssueCode =
  | "invalid_config"
  | "missing_probe"
  | "malformed_cases"
  | "empty_cases"
  | "malformed_case"
  | "duplicate_case"
  | "conflicting_case"
  | "unsafe_expectation"
  | "probe_execution_error"
  | "missing_probe_result"
  | "incomplete_probe_result"
  | "conflicting_probe_result"
  | "unexpected_allow"
  | "unexpected_deny"
  | "incomplete_live_coverage"
  | "incomplete_uat_coverage"
  | "incomplete_smoke_coverage"
  | "incomplete_operation_coverage"
  | "missing_tenant_boundary"
  | "missing_run_boundary";

export interface RoleScopedCounts {
  readonly totalCases: number;
  readonly executedCases: number;
  readonly liveAllowed: number;
  readonly liveDenied: number;
  readonly uatAllowed: number;
  readonly uatDenied: number;
  readonly smokeAllowed: number;
  readonly smokeDenied: number;
  readonly tenantBoundaryDenied: number;
  readonly runBoundaryDenied: number;
  readonly unexpectedAllows: number;
  readonly unexpectedDenies: number;
  readonly missingResults: number;
  readonly incompleteResults: number;
  readonly conflictingResults: number;
}

export interface RoleScopedEvaluation {
  readonly passed: boolean;
  readonly checkedCount: number;
  readonly violationCount: number;
  readonly counts: RoleScopedCounts;
  readonly issues: readonly RoleScopedIssueCode[];
  readonly result: VerifyCheckResult;
}

function cloneScope(scope: RoleWorkspaceScope): RoleWorkspaceScope {
  if (scope.kind === "live") return { kind: "live" };
  if (scope.kind === "uat") return { kind: "uat", workspaceId: scope.workspaceId };
  return { kind: "smoke", workspaceId: scope.workspaceId, runId: scope.runId };
}

function freezeCase({ expected: _expected, ...c }: RoleScopedProbeCase): RoleProbeRequest {
  return Object.freeze({
    ...c,
    actorScope: Object.freeze(cloneScope(c.actorScope)),
    targetScope: Object.freeze(cloneScope(c.targetScope)),
  });
}

function buildEvaluation(
  counts: RoleScopedCounts,
  issues: readonly RoleScopedIssueCode[],
  executionError: boolean,
): RoleScopedEvaluation {
  const passed = issues.length === 0;
  const checkedCount = counts.executedCases;
  const result: VerifyCheckResult = passed
    ? { id: ROLE_SCOPED_READS_AND_WRITES_CHECK_ID, status: "passed", checkedCount }
    : {
        id: ROLE_SCOPED_READS_AND_WRITES_CHECK_ID,
        status: "failed",
        reasonCode: executionError ? "check_execution_error" : "isolation_violation",
        checkedCount,
        violationCount: issues.length,
      };
  return { passed, checkedCount, violationCount: issues.length, counts, issues, result };
}

export async function verifyRoleScopedReadsAndWrites(
  input: RoleScopedCheckInput<unknown, unknown, unknown>,
): Promise<RoleScopedEvaluation> {
  if (!isRecord(input)) {
    return buildEvaluation(emptyRoleCounts(), ["invalid_config", "missing_probe"], false);
  }
  let config: ParsedRoleConfig | null;
  let rawCases: unknown;
  let rawProbe: unknown;
  try {
    config = parseConfig(input);
    rawCases = input["cases"];
    rawProbe = input["probe"];
  } catch {
    return buildEvaluation(emptyRoleCounts(), ["probe_execution_error"], true);
  }
  const pre = validatePre(config, rawProbe, rawCases);
  if (pre.length > 0 || config === null || !isProbeFn(rawProbe) || !Array.isArray(rawCases)) {
    return buildEvaluation(emptyRoleCounts(), pre, false);
  }
  const state: RoleEvalState = {
    counts: emptyRoleCounts(rawCases.length),
    issues: [],
    ops: { ar: 0, aw: 0, dr: 0, dw: 0 },
    executionError: false,
    controls: new Set(),
  };
  const validCases = collectValidCases(config, rawCases, state);
  const outcomes = await Promise.all(
    validCases.map(async (c) => {
      try {
        return { ok: true as const, c, outcome: await rawProbe(freezeCase(c)) };
      } catch {
        return { ok: false as const, c };
      }
    }),
  );
  for (const entry of outcomes) {
    if (!entry.ok) {
      state.executionError = true;
      state.issues.push("probe_execution_error");
    } else evaluateOutcome(config, entry.c, entry.outcome, state);
  }
  appendCompleteness(state);
  return buildEvaluation(state.counts, state.issues, state.executionError);
}

export function createRoleScopedReadsAndWritesAdapter(
  input: RoleScopedCheckInput<unknown, unknown, unknown>,
): VerifyCheckAdapter {
  let required = true;
  try {
    if (isRecord(input) && typeof input.required === "boolean") required = input.required;
  } catch {
    required = true;
  }
  return {
    check: { id: ROLE_SCOPED_READS_AND_WRITES_CHECK_ID, required },
    run: async () => (await verifyRoleScopedReadsAndWrites(input)).result,
  };
}
