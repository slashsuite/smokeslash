import { isRecord } from "./validate.ts";
export const isStr = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
export type WorkspaceScope =
  | { readonly kind: "live" }
  | { readonly kind: "uat"; readonly workspaceId: string }
  | { readonly kind: "smoke"; readonly workspaceId: string; readonly runId: string };
export function isValidToken(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.trim() === value && value.isWellFormed()
  );
}

function parseSmokeScope(raw: Record<string, unknown>, keyCount: number): WorkspaceScope | null {
  if (keyCount !== 3 || !isValidToken(raw.workspaceId) || !isValidToken(raw.runId)) return null;
  return Object.freeze({ kind: "smoke", workspaceId: raw.workspaceId, runId: raw.runId });
}

export function parseScope(raw: unknown): WorkspaceScope | null {
  if (!isRecord(raw)) return null;
  const keyCount = Object.keys(raw).length;
  if (raw.kind === "live") return keyCount === 1 ? Object.freeze({ kind: "live" }) : null;
  if (raw.kind === "uat") {
    return keyCount === 2 && isValidToken(raw.workspaceId)
      ? Object.freeze({ kind: "uat", workspaceId: raw.workspaceId })
      : null;
  }
  if (raw.kind === "smoke") return parseSmokeScope(raw, keyCount);
  return null;
}
