import { isRecord } from "./validate.ts";
export const isStr = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
export type WorkspaceScope =
  | { readonly kind: "live" }
  | { readonly kind: "uat"; readonly workspaceId: string }
  | { readonly kind: "smoke"; readonly workspaceId: string; readonly runId: string };
function parseNonLiveScope(k: unknown, w: unknown, r: unknown): WorkspaceScope | null {
  if (k === "uat" && isStr(w) && r === undefined) return { kind: "uat", workspaceId: w };
  if (k === "smoke" && isStr(w) && isStr(r)) return { kind: "smoke", workspaceId: w, runId: r };
  return null;
}

export function parseScope(raw: unknown): WorkspaceScope | null {
  if (!isRecord(raw)) return null;
  const { kind, workspaceId, runId } = raw;
  if (kind === "live") {
    return workspaceId === undefined && runId === undefined ? { kind: "live" } : null;
  }
  return parseNonLiveScope(kind, workspaceId, runId);
}
