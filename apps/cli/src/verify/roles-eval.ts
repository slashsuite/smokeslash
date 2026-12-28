import {
  caseSig,
  isConflictingOutcome,
  isUnsafeExpectation,
  parseCase,
  parseOutcome,
  scopesEqual,
  type ParsedRoleConfig,
} from "./roles-parse.ts";
import type {
  RoleExpectedDecision,
  RoleScopedCounts,
  RoleScopedIssueCode,
  RoleScopedProbeCase,
  RoleScopedProbeOutcome,
} from "./roles.ts";

export type MutableRoleCounts = { -readonly [K in keyof RoleScopedCounts]: number };

export interface RoleEvalState {
  counts: MutableRoleCounts;
  issues: RoleScopedIssueCode[];
  ops: { ar: number; aw: number; dr: number; dw: number };
  executionError: boolean;
  controls: Set<string>;
  denials: Set<string>;
}

export const emptyRoleCounts = (totalCases = 0): MutableRoleCounts => ({
  totalCases,
  executedCases: 0,
  liveAllowed: 0,
  liveDenied: 0,
  uatAllowed: 0,
  uatDenied: 0,
  smokeAllowed: 0,
  smokeDenied: 0,
  tenantBoundaryDenied: 0,
  runBoundaryDenied: 0,
  unexpectedAllows: 0,
  unexpectedDenies: 0,
  missingResults: 0,
  incompleteResults: 0,
  conflictingResults: 0,
});

function isTenantBoundary(config: ParsedRoleConfig, c: RoleScopedProbeCase): boolean {
  const hasTenant = c.actorTenant === config.tenant || c.targetTenant === config.tenant;
  return hasTenant && c.actorTenant !== c.targetTenant;
}

function isRunBoundary(config: ParsedRoleConfig, c: RoleScopedProbeCase): boolean {
  const reg = config.workspaces.smoke;
  if (c.actorScope.kind !== "smoke" || c.targetScope.kind !== "smoke") return false;
  if (
    c.actorScope.workspaceId !== reg.workspaceId ||
    c.targetScope.workspaceId !== reg.workspaceId
  ) {
    return false;
  }
  const hasRun = c.actorScope.runId === reg.runId || c.targetScope.runId === reg.runId;
  return hasRun && c.actorScope.runId !== c.targetScope.runId;
}

function recordWorkspaceDenial(
  config: ParsedRoleConfig,
  c: RoleScopedProbeCase,
  state: RoleEvalState,
): void {
  const tenant = config.tenant;
  const { live, uat, smoke } = config.workspaces;
  if (
    c.actorTenant === tenant &&
    c.targetTenant === tenant &&
    (scopesEqual(c.actorScope, smoke) || scopesEqual(c.actorScope, uat)) &&
    (scopesEqual(c.targetScope, live) || scopesEqual(c.targetScope, uat)) &&
    state.controls.has(caseSig({ ...c, targetScope: c.actorScope }))
  ) {
    state.denials.add(`${c.actorScope.kind}-${c.targetScope.kind}-${c.operation}`);
  }
}

function recordBoundary(
  config: ParsedRoleConfig,
  c: RoleScopedProbeCase,
  state: RoleEvalState,
): void {
  const tenant = config.tenant;
  recordWorkspaceDenial(config, c, state);
  if (
    isTenantBoundary(config, c) &&
    state.controls.has(caseSig({ ...c, actorTenant: tenant, targetTenant: tenant }))
  ) {
    state.counts.tenantBoundaryDenied += 1;
    state.denials.add(`tenant-${c.operation}`);
  }
  const smoke = config.workspaces.smoke;
  if (
    isRunBoundary(config, c) &&
    state.controls.has(caseSig({ ...c, actorScope: smoke, targetScope: smoke }))
  ) {
    state.counts.runBoundaryDenied += 1;
    state.denials.add(`run-${c.operation}`);
  }
}

function recordWorkspace(
  config: ParsedRoleConfig,
  c: RoleScopedProbeCase,
  allow: boolean,
  state: RoleEvalState,
): void {
  if (c.targetTenant !== config.tenant) return;
  if (scopesEqual(c.targetScope, config.workspaces.live)) {
    state.counts[allow ? "liveAllowed" : "liveDenied"] += 1;
  } else if (scopesEqual(c.targetScope, config.workspaces.uat)) {
    state.counts[allow ? "uatAllowed" : "uatDenied"] += 1;
  } else if (scopesEqual(c.targetScope, config.workspaces.smoke)) {
    state.counts[allow ? "smokeAllowed" : "smokeDenied"] += 1;
  }
}

function hit(state: RoleEvalState, key: keyof MutableRoleCounts, code: RoleScopedIssueCode): void {
  state.counts[key] += 1;
  state.issues.push(code);
}

function matchOutcome(
  c: RoleScopedProbeCase,
  rawOutcome: unknown,
  state: RoleEvalState,
): RoleScopedProbeOutcome | null {
  if (rawOutcome === undefined || rawOutcome === null) {
    hit(state, "missingResults", "missing_probe_result");
    return null;
  }
  const outcome = parseOutcome(rawOutcome);
  if (outcome === null) {
    hit(state, "incompleteResults", "incomplete_probe_result");
    return null;
  }
  if (isConflictingOutcome(c, outcome)) {
    hit(state, "conflictingResults", "conflicting_probe_result");
    return null;
  }
  return outcome;
}

function recordMatchingOutcome(
  config: ParsedRoleConfig,
  c: RoleScopedProbeCase,
  allow: boolean,
  state: RoleEvalState,
): void {
  state.counts.executedCases += 1;
  if (allow) {
    state.ops[c.operation === "read" ? "ar" : "aw"] += 1;
  } else {
    state.ops[c.operation === "read" ? "dr" : "dw"] += 1;
    recordBoundary(config, c, state);
  }
  recordWorkspace(config, c, allow, state);
}

export function evaluateOutcome(
  config: ParsedRoleConfig,
  c: RoleScopedProbeCase,
  rawOutcome: unknown,
  state: RoleEvalState,
): void {
  const outcome = matchOutcome(c, rawOutcome, state);
  if (outcome === null) return;
  if (c.expected === "deny" && outcome.decision === "allowed") {
    hit(state, "unexpectedAllows", "unexpected_allow");
    return;
  }
  if (c.expected === "allow" && outcome.decision === "denied") {
    hit(state, "unexpectedDenies", "unexpected_deny");
    return;
  }
  recordMatchingOutcome(config, c, outcome.decision === "allowed", state);
}

export function collectValidCases(
  config: ParsedRoleConfig,
  rawCases: readonly unknown[],
  state: RoleEvalState,
): RoleScopedProbeCase[] {
  const valid: RoleScopedProbeCase[] = [];
  const seenIds = new Set<string>();
  const seenSigs = new Map<string, RoleExpectedDecision>();
  for (const rawCase of rawCases) {
    const c = parseCase(rawCase);
    if (c === null) {
      state.issues.push("malformed_case");
      continue;
    }
    if (c.application !== config.application) {
      state.issues.push("conflicting_case");
      continue;
    }
    if (seenIds.has(c.id)) {
      state.issues.push("duplicate_case");
      continue;
    }
    seenIds.add(c.id);
    if (isUnsafeExpectation(c)) {
      state.issues.push("unsafe_expectation");
      continue;
    }
    const sig = caseSig(c);
    const prev = seenSigs.get(sig);
    if (prev !== undefined && prev !== c.expected) {
      state.issues.push("conflicting_case");
      continue;
    }
    seenSigs.set(sig, c.expected);
    if (c.expected === "allow") state.controls.add(sig);
    valid.push(c);
  }
  return valid;
}

export function appendCompleteness(state: RoleEvalState): void {
  const { counts: c, ops } = state;
  const checks: readonly [boolean, RoleScopedIssueCode][] = [
    [c.liveAllowed === 0 || c.liveDenied === 0, "incomplete_live_coverage"],
    [c.uatAllowed === 0 || c.uatDenied === 0, "incomplete_uat_coverage"],
    [c.smokeAllowed === 0 || c.smokeDenied === 0, "incomplete_smoke_coverage"],
    [Object.values(ops).includes(0), "incomplete_operation_coverage"],
    [
      !state.denials.has("tenant-read") || !state.denials.has("tenant-write"),
      "missing_tenant_boundary",
    ],
    [
      !["smoke-live-read", "smoke-uat-read", "smoke-uat-write", "uat-live-read"].every((key) =>
        state.denials.has(key),
      ),
      "missing_workspace_boundary",
    ],
    [!state.denials.has("run-read") || !state.denials.has("run-write"), "missing_run_boundary"],
  ];
  for (const [missing, issue] of checks) if (missing) state.issues.push(issue);
}
