import { isRecord } from "./validate.ts";
import {
  b,
  id,
  isReader,
  parseDeclared,
  parseRole,
  parseTable,
  safe,
  tKey,
} from "./grants-parse.ts";
import type { VerifyCheckAdapter } from "./runner.ts";
import type { VerifyCheckResult } from "./types.ts";

export const DECLARED_TABLES_AND_GRANTS_CHECK_ID = "declared-tables-and-grants";
export type TablePrivilege =
  | "SELECT"
  | "INSERT"
  | "UPDATE"
  | "DELETE"
  | "TRUNCATE"
  | "REFERENCES"
  | "TRIGGER";
export type DeclaredTableKind = "protected" | "exempted" | "lifecycle";

export interface DeclaredTableRequirement {
  readonly schema: string;
  readonly table: string;
  readonly kind: DeclaredTableKind;
  readonly allowedPrivileges: readonly TablePrivilege[];
}
export interface RuntimeRoleEvidence {
  readonly name: string;
  readonly isSuperuser: boolean;
  readonly bypassRls: boolean;
  readonly canCreateSchema: boolean;
  readonly canAssumeElevatedRole: boolean;
}
export interface TableGrantsEvidence {
  readonly schema: string;
  readonly table: string;
  readonly ownerRole: string;
  readonly rlsEnabled: boolean;
  readonly forceRls: boolean;
  readonly hasRestrictivePolicy: boolean;
  readonly effectivePrivileges: readonly TablePrivilege[];
}
export interface GrantsMetadataEvidence {
  readonly runtimeRole: RuntimeRoleEvidence;
  readonly tables: readonly TableGrantsEvidence[];
}
export type GrantsMetadataReader<E = GrantsMetadataEvidence> = () => E | Promise<E>;
export interface DeclaredTablesAndGrantsInput<
  D = DeclaredTableRequirement,
  E = GrantsMetadataEvidence,
> {
  readonly declaredTables: readonly D[];
  readonly readMetadata: GrantsMetadataReader<E>;
  readonly expectedRuntimeRole?: string;
  readonly required?: boolean;
}
export type GrantsIssueCode =
  | "invalid_input"
  | "invalid_reader"
  | "empty_declarations"
  | "malformed_declaration"
  | "duplicate_declared_table"
  | "reader_error"
  | "missing_evidence"
  | "empty_evidence"
  | "malformed_runtime_role"
  | "runtime_role_mismatch"
  | "unsafe_runtime_role"
  | "malformed_table_evidence"
  | "duplicate_table_evidence"
  | "missing_table_evidence"
  | "undeclared_table_evidence"
  | "runtime_role_owns_table"
  | "rls_not_enabled"
  | "rls_not_forced"
  | "missing_restrictive_policy"
  | "forbidden_truncate_grant"
  | "exempted_table_write_grant"
  | "missing_required_privilege"
  | "unexpected_privilege";
export interface GrantsCheckCounts {
  readonly declared: number;
  readonly observed: number;
  readonly matched: number;
  readonly missing: number;
  readonly undeclared: number;
  readonly duplicate: number;
  readonly roleViolations: number;
  readonly rlsViolations: number;
  readonly privilegeViolations: number;
  readonly malformed: number;
}
export interface GrantsCheckEvaluation {
  readonly passed: boolean;
  readonly checkedCount: number;
  readonly violationCount: number;
  readonly counts: GrantsCheckCounts;
  readonly issues: readonly GrantsIssueCode[];
  readonly result: VerifyCheckResult;
}

type Dec = DeclaredTableRequirement;
type Obs = TableGrantsEvidence;
type Role = RuntimeRoleEvidence;
type MutableCounts = { -readonly [K in keyof GrantsCheckCounts]: number };
type State = { counts: MutableCounts; issues: GrantsIssueCode[] };

const add = (s: State, code: GrantsIssueCode, k?: keyof MutableCounts): void => {
  if (k) s.counts[k] += 1;
  s.issues.push(code);
};

function checkForbidden(kind: DeclaredTableKind, p: TablePrivilege, s: State): boolean {
  if (p === "TRUNCATE") return (add(s, "forbidden_truncate_grant", "privilegeViolations"), true);
  if (kind !== "exempted" || p === "SELECT") return false;
  return (add(s, "exempted_table_write_grant", "privilegeViolations"), true);
}

function finish(
  checkedCount: number,
  s: State,
  reasonCode: "grant_violation" | "check_execution_error" = "grant_violation",
): GrantsCheckEvaluation {
  const checkId = DECLARED_TABLES_AND_GRANTS_CHECK_ID;
  const violationCount = s.issues.length;
  const result: VerifyCheckResult =
    violationCount === 0
      ? { id: checkId, status: "passed", checkedCount }
      : { id: checkId, status: "failed", reasonCode, checkedCount, violationCount };
  return {
    passed: violationCount === 0,
    checkedCount,
    violationCount,
    counts: s.counts,
    issues: s.issues,
    result,
  };
}

function indexDeclared(raw: unknown, s: State): Map<string, Dec> {
  const byKey = new Map<string, Dec>();
  if (!Array.isArray(raw)) return (add(s, "invalid_input"), byKey);
  if (raw.length === 0) return (add(s, "empty_declarations"), byKey);
  for (const item of raw) {
    const parsed = parseDeclared(item);
    if (!parsed) add(s, "malformed_declaration", "malformed");
    else if (byKey.has(tKey(parsed.schema, parsed.table)))
      add(s, "duplicate_declared_table", "duplicate");
    else {
      byKey.set(tKey(parsed.schema, parsed.table), parsed);
      for (const p of parsed.allowedPrivileges) checkForbidden(parsed.kind, p, s);
    }
  }
  s.counts.declared = byKey.size;
  return byKey;
}

function inspectRole(raw: unknown, expected: string | undefined, s: State): Role | null {
  const r = parseRole(raw);
  if (!r) return (add(s, "malformed_runtime_role", "malformed"), null);
  if (expected !== undefined && r.name !== expected)
    add(s, "runtime_role_mismatch", "roleViolations");
  for (const bad of [r.isSuperuser, r.bypassRls, r.canCreateSchema, r.canAssumeElevatedRole]) {
    if (bad) add(s, "unsafe_runtime_role", "roleViolations");
  }
  return r;
}

function comparePrivs(dec: Dec, obs: Obs, s: State): void {
  const allowed = new Set<TablePrivilege>(dec.allowedPrivileges);
  const effective = new Set<TablePrivilege>(obs.effectivePrivileges);
  for (const p of allowed)
    if (!effective.has(p)) add(s, "missing_required_privilege", "privilegeViolations");
  for (const p of effective) {
    if (!checkForbidden(dec.kind, p, s) && !allowed.has(p))
      add(s, "unexpected_privilege", "privilegeViolations");
  }
}

function compareTable(dec: Dec, obs: Obs, role: Role | null, s: State): void {
  const before = s.issues.length;
  if (role && obs.ownerRole === role.name) add(s, "runtime_role_owns_table", "roleViolations");
  if (dec.kind === "protected") {
    if (!obs.rlsEnabled) add(s, "rls_not_enabled", "rlsViolations");
    if (!obs.forceRls) add(s, "rls_not_forced", "rlsViolations");
    if (!obs.hasRestrictivePolicy) add(s, "missing_restrictive_policy", "rlsViolations");
  }
  comparePrivs(dec, obs, s);
  if (s.issues.length === before) s.counts.matched += 1;
}

function inspectTables(
  rawTables: readonly unknown[],
  byKey: ReadonlyMap<string, Dec>,
  role: Role | null,
  s: State,
): void {
  const seen = new Set<string>();
  const matched = new Set<string>();
  s.counts.observed = rawTables.length;
  for (const raw of rawTables) {
    const obs = parseTable(raw);
    if (!obs) add(s, "malformed_table_evidence", "malformed");
    else if (seen.has(tKey(obs.schema, obs.table))) add(s, "duplicate_table_evidence", "duplicate");
    else {
      const key = tKey(obs.schema, obs.table);
      seen.add(key);
      const dec = byKey.get(key);
      if (!dec) add(s, "undeclared_table_evidence", "undeclared");
      else {
        matched.add(key);
        compareTable(dec, obs, role, s);
      }
    }
  }
  for (const key of byKey.keys())
    if (!matched.has(key)) add(s, "missing_table_evidence", "missing");
}

export async function evaluateDeclaredTablesAndGrants<D = Dec, E = GrantsMetadataEvidence>(
  input: DeclaredTablesAndGrantsInput<D, E>,
): Promise<GrantsCheckEvaluation> {
  const s: State = {
    counts: {
      declared: 0,
      observed: 0,
      matched: 0,
      missing: 0,
      undeclared: 0,
      duplicate: 0,
      roleViolations: 0,
      rlsViolations: 0,
      privilegeViolations: 0,
      malformed: 0,
    },
    issues: [],
  };
  const parsed = safe(() => {
    if (!isRecord(input)) return (add(s, "invalid_input"), null);
    const expected = input.expectedRuntimeRole;
    if (expected !== undefined && !id(expected)) add(s, "invalid_input");
    const byKey = indexDeclared(input.declaredTables, s);
    const reader = isReader(input.readMetadata) ? input.readMetadata : null;
    if (!reader) add(s, "invalid_reader");
    return s.issues.length > 0 || !reader
      ? null
      : { byKey, reader, expected: id(expected) ? expected : undefined };
  });
  if (!parsed) {
    if (s.issues.length > 0) return finish(0, s);
    add(s, "invalid_input");
    return finish(0, s, "check_execution_error");
  }
  let raw: unknown;
  try {
    raw = await parsed.reader();
  } catch {
    return (add(s, "reader_error"), finish(0, s, "check_execution_error"));
  }
  if (!isRecord(raw)) return (add(s, "missing_evidence"), finish(0, s));
  const role = inspectRole(raw.runtimeRole, parsed.expected, s);
  const n = parsed.byKey.size;
  if (!Array.isArray(raw.tables)) return (add(s, "missing_evidence"), finish(n, s));
  if (raw.tables.length === 0)
    return ((s.counts.missing = n), add(s, "empty_evidence"), finish(n, s));
  inspectTables(raw.tables, parsed.byKey, role, s);
  return finish(n, s);
}

export function createDeclaredTablesAndGrantsAdapter<D = Dec, E = GrantsMetadataEvidence>(
  input: DeclaredTablesAndGrantsInput<D, E>,
): VerifyCheckAdapter {
  const required = safe(() => (isRecord(input) && b(input.required) ? input.required : null));
  return {
    check: { id: DECLARED_TABLES_AND_GRANTS_CHECK_ID, required: required ?? true },
    run: async () => (await evaluateDeclaredTablesAndGrants(input)).result,
  };
}
