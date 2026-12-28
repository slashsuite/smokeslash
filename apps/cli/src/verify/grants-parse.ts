import type {
  DeclaredTableRequirement,
  GrantsMetadataReader,
  RuntimeRoleEvidence,
  TableGrantsEvidence,
  TablePrivilege,
} from "./grants.ts";
import { isRecord } from "./validate.ts";

const PRIV_SET = new Set("SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER".split(","));

export const isPlain = (v: unknown): v is Record<string, unknown> =>
  isRecord(v) && !Array.isArray(v);
export const b = (v: unknown): v is boolean => typeof v === "boolean";
export const isReader = (v: unknown): v is GrantsMetadataReader<unknown> => typeof v === "function";
export const id = (v: unknown): v is string =>
  typeof v === "string" && v.length > 0 && v.trim() === v && v.isWellFormed() && !v.includes("\0");
const isPriv = (v: unknown): v is TablePrivilege => typeof v === "string" && PRIV_SET.has(v);
export const tKey = (s: string, t: string): string => JSON.stringify([s, t]);

export const safe = <T>(fn: () => T | null): T | null => {
  try {
    return fn();
  } catch {
    return null;
  }
};

function parsePrivs(raw: unknown): readonly TablePrivilege[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<TablePrivilege>();
  for (const item of raw) {
    if (!isPriv(item) || seen.has(item)) return null;
    seen.add(item);
  }
  return [...seen];
}

export const parseDeclared = (raw: unknown): DeclaredTableRequirement | null =>
  safe(() => {
    if (!isPlain(raw)) return null;
    const { schema, table, kind, allowedPrivileges } = raw;
    const privs = parsePrivs(allowedPrivileges);
    if (!id(schema) || !id(table) || !privs) return null;
    if (kind !== "protected" && kind !== "exempted" && kind !== "lifecycle") return null;
    return { schema, table, kind, allowedPrivileges: privs };
  });

export const parseRole = (raw: unknown): RuntimeRoleEvidence | null =>
  safe(() => {
    if (!isPlain(raw)) return null;
    const { name, isSuperuser, bypassRls, canCreateSchema, canAssumeElevatedRole } = raw;
    if (
      !id(name) ||
      !b(isSuperuser) ||
      !b(bypassRls) ||
      !b(canCreateSchema) ||
      !b(canAssumeElevatedRole)
    )
      return null;
    return { name, isSuperuser, bypassRls, canCreateSchema, canAssumeElevatedRole };
  });

export const parseTable = (raw: unknown): TableGrantsEvidence | null =>
  safe(() => {
    if (!isPlain(raw)) return null;
    const privs = parsePrivs(raw.effectivePrivileges);
    const { schema, table, ownerRole, rlsEnabled, forceRls, hasRestrictivePolicy } = raw;
    if (
      !id(schema) ||
      !id(table) ||
      !id(ownerRole) ||
      !privs ||
      !b(rlsEnabled) ||
      !b(forceRls) ||
      !b(hasRestrictivePolicy)
    )
      return null;
    return {
      schema,
      table,
      ownerRole,
      rlsEnabled,
      forceRls,
      hasRestrictivePolicy,
      effectivePrivileges: privs,
    };
  });
