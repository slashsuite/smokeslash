import type { RoleScopedProbeCase, RoleWorkspaceScope as Scope } from "../src/verify/roles.ts";
type CaseTuple = readonly [
  string,
  string,
  Scope,
  Scope,
  "read" | "write",
  "allow" | "deny",
  string?,
];

export const APP = "notes-app";
export const TENANT = "tenant-secret-alpha";
export function makeCase(t: CaseTuple): RoleScopedProbeCase {
  const [id, role, actorScope, targetScope, operation, expected, actorTenant = TENANT] = t;
  return {
    id,
    application: APP,
    actor: `actor-${role}`,
    role,
    actorTenant,
    actorScope,
    targetTenant: TENANT,
    targetScope,
    operation,
    expected,
  };
}
export const OTHER_TENANT = "tenant-secret-beta";
export const LIVE = { kind: "live" } as const;
export const UAT = { kind: "uat", workspaceId: "uat-shared-01" } as const;
export const SMOKE = { kind: "smoke", workspaceId: "smoke-auto-01", runId: "run-001" } as const;
export const OTHER_RUN = { kind: "smoke", workspaceId: "smoke-auto-01", runId: "run-002" } as const;
export const WORKSPACES = { live: LIVE, uat: UAT, smoke: SMOKE };

export const PASSING_CASES: readonly RoleScopedProbeCase[] = (
  [
    ["live-reader-read", "reader", LIVE, LIVE, "read", "allow"],
    ["live-writer-write-denied", "writer", LIVE, LIVE, "write", "deny"],
    ["live-outsider-read-denied", "none", LIVE, LIVE, "read", "deny"],
    ["uat-reader-read", "reader", UAT, UAT, "read", "allow"],
    ["uat-writer-write", "writer", UAT, UAT, "write", "allow"],
    ["uat-reader-write-denied", "reader", UAT, UAT, "write", "deny"],
    ["smoke-reader-read", "reader", SMOKE, SMOKE, "read", "allow"],
    ["smoke-writer-write", "writer", SMOKE, SMOKE, "write", "allow"],
    ["smoke-reader-write-denied", "reader", SMOKE, SMOKE, "write", "deny"],
    ["uat-live-read", "reader", UAT, LIVE, "read", "deny"],
    ["cross-tenant-write", "writer", UAT, UAT, "write", "deny", OTHER_TENANT],
    ["cross-run-read", "reader", OTHER_RUN, SMOKE, "read", "deny"],
    ["smoke-live-read", "reader", SMOKE, LIVE, "read", "deny"],
    ["smoke-uat-read", "reader", SMOKE, UAT, "read", "deny"],
    ["smoke-uat-write", "writer", SMOKE, UAT, "write", "deny"],
    ["smoke-to-live-write-denied", "writer", SMOKE, LIVE, "write", "deny"],
    ["cross-tenant-uat-read-denied", "reader", UAT, UAT, "read", "deny", OTHER_TENANT],
    ["cross-run-smoke-write-denied", "writer", OTHER_RUN, SMOKE, "write", "deny"],
  ] as const satisfies readonly CaseTuple[]
).map(makeCase);
