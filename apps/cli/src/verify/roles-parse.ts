import type {
  RegisteredRoleWorkspaces,
  RoleExpectedDecision,
  RoleOperation,
  RoleProbeDecision,
  RoleScopedIssueCode,
  RoleScopedProbeCase,
  RoleScopedProbeOutcome,
  RoleWorkspaceScope,
} from "./roles.ts";

export interface ParsedRoleConfig {
  readonly application: string;
  readonly tenant: string;
  readonly workspaces: RegisteredRoleWorkspaces;
}

export const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const isOp = (v: unknown): v is RoleOperation => v === "read" || v === "write";
const isExp = (v: unknown): v is RoleExpectedDecision => v === "allow" || v === "deny";
const isDec = (v: unknown): v is RoleProbeDecision => v === "allowed" || v === "denied";
const isOptionalBool = (v: unknown): v is boolean | undefined =>
  v === undefined || typeof v === "boolean";
export const isProbeFn = (v: unknown): v is (request: RoleScopedProbeCase) => unknown =>
  typeof v === "function";

export function scopesEqual(a: RoleWorkspaceScope, b: RoleWorkspaceScope): boolean {
  if (a.kind === "live") return b.kind === "live";
  if (a.kind === "uat") return b.kind === "uat" && a.workspaceId === b.workspaceId;
  return b.kind === "smoke" && a.workspaceId === b.workspaceId && a.runId === b.runId;
}

const scopeTuple = (s: RoleWorkspaceScope): readonly string[] => {
  if (s.kind === "live") return ["live"];
  return s.kind === "uat" ? ["uat", s.workspaceId] : ["smoke", s.workspaceId, s.runId];
};

export const caseSig = (c: RoleScopedProbeCase): string =>
  JSON.stringify([
    c.application,
    c.actor,
    c.role,
    c.actorTenant,
    scopeTuple(c.actorScope),
    c.targetTenant,
    scopeTuple(c.targetScope),
    c.operation,
  ]);

function parseNonLiveScope(k: unknown, w: unknown, r: unknown): RoleWorkspaceScope | null {
  if (k === "uat" && isStr(w) && r === undefined) return { kind: "uat", workspaceId: w };
  if (k === "smoke" && isStr(w) && isStr(r)) return { kind: "smoke", workspaceId: w, runId: r };
  return null;
}

function parseScope(raw: unknown): RoleWorkspaceScope | null {
  if (!isObj(raw)) return null;
  const { kind, workspaceId, runId } = raw;
  if (kind === "live") {
    return workspaceId === undefined && runId === undefined ? { kind: "live" } : null;
  }
  return parseNonLiveScope(kind, workspaceId, runId);
}

export function parseConfig(raw: Record<string, unknown>): ParsedRoleConfig | null {
  const { application, tenant } = raw;
  const ws = raw["workspaces"];
  if (!isStr(application) || !isStr(tenant) || !isObj(ws)) return null;
  const live = parseScope(ws["live"]);
  const uat = parseScope(ws["uat"]);
  const smoke = parseScope(ws["smoke"]);
  if (live?.kind !== "live" || uat?.kind !== "uat" || smoke?.kind !== "smoke") return null;
  return { application, tenant, workspaces: { live, uat, smoke } };
}

function parseCaseIdentity(
  raw: Record<string, unknown>,
): Pick<
  RoleScopedProbeCase,
  "id" | "application" | "actor" | "role" | "actorTenant" | "targetTenant"
> | null {
  const { id, application, actor, role, actorTenant, targetTenant } = raw;
  if (!isStr(id) || !isStr(application) || !isStr(actor) || !isStr(role)) return null;
  if (!isStr(actorTenant) || !isStr(targetTenant)) return null;
  return { id, application, actor, role, actorTenant, targetTenant };
}

export function parseCase(raw: unknown): RoleScopedProbeCase | null {
  try {
    if (!isObj(raw)) return null;
    const identity = parseCaseIdentity(raw);
    if (identity === null) return null;
    const actorScope = parseScope(raw["actorScope"]);
    const targetScope = parseScope(raw["targetScope"]);
    const { operation, expected } = raw;
    if (actorScope === null || targetScope === null || !isOp(operation) || !isExp(expected)) {
      return null;
    }
    return { ...identity, actorScope, targetScope, operation, expected };
  } catch {
    return null;
  }
}

function parseOutcomeCore(
  raw: Record<string, unknown>,
): Omit<RoleScopedProbeOutcome, "mutated"> | null {
  const { caseId, operation, decision, targetTenant } = raw;
  if (!isStr(caseId) || !isOp(operation) || !isDec(decision) || !isStr(targetTenant)) {
    return null;
  }
  const targetScope = parseScope(raw["targetScope"]);
  if (targetScope === null) return null;
  return { caseId, operation, decision, targetTenant, targetScope };
}

export function parseOutcome(raw: unknown): RoleScopedProbeOutcome | null {
  try {
    if (!isObj(raw)) return null;
    const core = parseOutcomeCore(raw);
    const { mutated } = raw;
    if (core === null || !isOptionalBool(mutated)) return null;
    if (core.operation === "write" && typeof mutated !== "boolean") return null;
    return mutated === undefined ? core : { ...core, mutated };
  } catch {
    return null;
  }
}

function isConflictingMutation(o: RoleScopedProbeOutcome): boolean {
  if (o.mutated === true) {
    return o.decision === "denied" || o.operation === "read" || o.targetScope.kind === "live";
  }
  return o.operation === "write" && o.decision === "allowed";
}

export const isUnsafeExpectation = (c: RoleScopedProbeCase): boolean =>
  c.expected === "allow" &&
  ((c.targetScope.kind === "live" && c.operation === "write") ||
    c.actorTenant !== c.targetTenant ||
    !scopesEqual(c.actorScope, c.targetScope));

export const isConflictingOutcome = (c: RoleScopedProbeCase, o: RoleScopedProbeOutcome): boolean =>
  o.caseId !== c.id ||
  o.operation !== c.operation ||
  o.targetTenant !== c.targetTenant ||
  !scopesEqual(o.targetScope, c.targetScope) ||
  isConflictingMutation(o);

export function validatePre(
  config: ParsedRoleConfig | null,
  rawProbe: unknown,
  rawCases: unknown,
): RoleScopedIssueCode[] {
  const pre: RoleScopedIssueCode[] = [];
  if (config === null) pre.push("invalid_config");
  if (!isProbeFn(rawProbe)) pre.push("missing_probe");
  if (!Array.isArray(rawCases)) pre.push("malformed_cases");
  else if (rawCases.length === 0) pre.push("empty_cases");
  return pre;
}
