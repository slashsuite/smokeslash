import type { RoleScopedProbeCase, RoleWorkspaceScope as Scope } from "../src/verify/roles.ts";
export type CaseTuple = readonly [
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
