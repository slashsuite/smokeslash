import type { InventoryRow, SmokeOwnershipTarget } from "./cleanup.ts";
import type { GrantsMetadataEvidence, TableGrantsEvidence } from "./grants.ts";

export const EXAMPLE_NOTES_APP = "notes";
export const EXAMPLE_NOTES_TENANT = "garden";
export const EXAMPLE_OTHER_TENANT = "orchard";
export const EXAMPLE_RUNTIME_ROLE = "notes_runtime";
const EXAMPLE_OWNER_ROLE = "notes_owner";

export const EXAMPLE_LIVE_SCOPE = { kind: "live" } as const;
export const EXAMPLE_UAT_SCOPE = { kind: "uat", workspaceId: "planning" } as const;
export const EXAMPLE_SMOKE_SCOPE = {
  kind: "smoke",
  workspaceId: "checks",
  runId: "smoke-run-001",
} as const;
export const EXAMPLE_OTHER_SMOKE_SCOPE = {
  kind: "smoke",
  workspaceId: "checks",
  runId: "smoke-run-002",
} as const;

export const EXAMPLE_CLEANUP_TARGET: SmokeOwnershipTarget = {
  application: EXAMPLE_NOTES_APP,
  tenant: EXAMPLE_NOTES_TENANT,
  kind: "smoke",
  workspaceId: EXAMPLE_SMOKE_SCOPE.workspaceId,
  runId: EXAMPLE_SMOKE_SCOPE.runId,
};

interface CatalogTableGrant {
  readonly schema: string;
  readonly table: string;
  readonly ownerRole: string;
  readonly rlsEnabled: boolean;
  readonly forceRls: boolean;
  readonly hasRestrictivePolicy: boolean;
  readonly privilegesByRole: Readonly<
    Record<string, readonly TableGrantsEvidence["effectivePrivileges"][number][]>
  >;
}

function buildNotesCatalogTables(breakGrants: boolean): readonly CatalogTableGrant[] {
  const rwPrivileges: readonly TableGrantsEvidence["effectivePrivileges"][number][] = [
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
  ];
  return [
    {
      schema: "public",
      table: "notes",
      ownerRole: EXAMPLE_OWNER_ROLE,
      rlsEnabled: !breakGrants,
      forceRls: !breakGrants,
      hasRestrictivePolicy: true,
      privilegesByRole: { [EXAMPLE_RUNTIME_ROLE]: rwPrivileges },
    },
    {
      schema: "public",
      table: "note_outbox",
      ownerRole: EXAMPLE_OWNER_ROLE,
      rlsEnabled: true,
      forceRls: true,
      hasRestrictivePolicy: true,
      privilegesByRole: { [EXAMPLE_RUNTIME_ROLE]: rwPrivileges },
    },
    {
      schema: "public",
      table: "workspace_runs",
      ownerRole: EXAMPLE_OWNER_ROLE,
      rlsEnabled: false,
      forceRls: false,
      hasRestrictivePolicy: false,
      privilegesByRole: { [EXAMPLE_RUNTIME_ROLE]: rwPrivileges },
    },
    {
      schema: "public",
      table: "note_categories",
      ownerRole: EXAMPLE_OWNER_ROLE,
      rlsEnabled: false,
      forceRls: false,
      hasRestrictivePolicy: false,
      privilegesByRole: { [EXAMPLE_RUNTIME_ROLE]: ["SELECT"] },
    },
  ];
}

export function inspectNotesCatalogMetadata(breakGrants: boolean): GrantsMetadataEvidence {
  const catalogTables = buildNotesCatalogTables(breakGrants);
  const tables: TableGrantsEvidence[] = catalogTables.map((entry) => ({
    schema: entry.schema,
    table: entry.table,
    ownerRole: entry.ownerRole,
    rlsEnabled: entry.rlsEnabled,
    forceRls: entry.forceRls,
    hasRestrictivePolicy: entry.hasRestrictivePolicy,
    effectivePrivileges: entry.privilegesByRole[EXAMPLE_RUNTIME_ROLE] ?? [],
  }));

  return {
    runtimeRole: {
      name: EXAMPLE_RUNTIME_ROLE,
      isSuperuser: false,
      bypassRls: false,
      canCreateSchema: false,
      canAssumeElevatedRole: false,
    },
    tables,
  };
}

export interface NotesDatabase {
  snapshot(): readonly InventoryRow[];
  deleteByPredicate(predicate: (row: InventoryRow) => boolean): number;
}

function createInitialInventoryRows(): readonly InventoryRow[] {
  return [
    {
      table: "notes",
      rowId: "note-live-001",
      application: EXAMPLE_NOTES_APP,
      tenant: EXAMPLE_NOTES_TENANT,
      scope: EXAMPLE_LIVE_SCOPE,
      digest: "sha256:notes-live-001",
    },
    {
      table: "notes",
      rowId: "note-uat-001",
      application: EXAMPLE_NOTES_APP,
      tenant: EXAMPLE_NOTES_TENANT,
      scope: EXAMPLE_UAT_SCOPE,
      digest: "sha256:notes-uat-001",
    },
    {
      table: "notes",
      rowId: "note-smoke-001",
      application: EXAMPLE_NOTES_APP,
      tenant: EXAMPLE_NOTES_TENANT,
      scope: EXAMPLE_SMOKE_SCOPE,
      digest: "sha256:notes-smoke-001",
    },
    {
      table: "note_outbox",
      rowId: "outbox-smoke-001",
      application: EXAMPLE_NOTES_APP,
      tenant: EXAMPLE_NOTES_TENANT,
      scope: EXAMPLE_SMOKE_SCOPE,
      digest: "sha256:outbox-smoke-001",
    },
    {
      table: "notes",
      rowId: "note-smoke-002",
      application: EXAMPLE_NOTES_APP,
      tenant: EXAMPLE_NOTES_TENANT,
      scope: EXAMPLE_OTHER_SMOKE_SCOPE,
      digest: "sha256:notes-smoke-002",
    },
    {
      table: "notes",
      rowId: "note-orchard-001",
      application: EXAMPLE_NOTES_APP,
      tenant: EXAMPLE_OTHER_TENANT,
      scope: EXAMPLE_LIVE_SCOPE,
      digest: "sha256:notes-orchard-001",
    },
  ];
}

export function createSeededNotesDatabase(): NotesDatabase {
  const rows: InventoryRow[] = [...createInitialInventoryRows()];
  return {
    snapshot() {
      return rows.map((row) => ({ ...row, scope: { ...row.scope } }));
    },
    deleteByPredicate(predicate) {
      let removed = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const row = rows[i];
        if (row !== undefined && predicate(row)) {
          rows.splice(i, 1);
          removed += 1;
        }
      }
      return removed;
    },
  };
}

function isOwnedBySmokeTarget(row: InventoryRow, target: SmokeOwnershipTarget): boolean {
  return (
    row.application === target.application &&
    row.tenant === target.tenant &&
    row.scope.kind === "smoke" &&
    row.scope.workspaceId === target.workspaceId &&
    row.scope.runId === target.runId
  );
}

export function cleanupNotesSmokeRun(
  db: NotesDatabase,
  target: SmokeOwnershipTarget,
  breakCleanup: boolean,
): number {
  const tablesToClean = breakCleanup ? new Set(["notes"]) : new Set(["notes", "note_outbox"]);
  return db.deleteByPredicate(
    (row) => tablesToClean.has(row.table) && isOwnedBySmokeTarget(row, target),
  );
}
