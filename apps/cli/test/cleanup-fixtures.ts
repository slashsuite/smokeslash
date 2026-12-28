import type {
  InventoryRow,
  InventoryRowScope,
  SmokeOwnershipTarget,
} from "../src/verify/cleanup.ts";
const TARGET: SmokeOwnershipTarget = {
  application: "notes",
  tenant: "tenant-alpha-secret",
  kind: "smoke",
  workspaceId: "ws-smoke-1",
  runId: "run-42",
};

const OWNED_SCOPE: InventoryRowScope = {
  kind: "smoke",
  workspaceId: TARGET.workspaceId,
  runId: TARGET.runId,
};

function makeRow(
  table: string,
  rowId: string,
  scope: InventoryRowScope,
  overrides: Partial<Pick<InventoryRow, "application" | "tenant" | "digest">> = {},
): InventoryRow {
  return {
    table,
    rowId,
    application: overrides.application ?? TARGET.application,
    tenant: overrides.tenant ?? TARGET.tenant,
    scope,
    ...(overrides.digest !== undefined ? { digest: overrides.digest } : {}),
  };
}

const OWNED_ROWS: readonly InventoryRow[] = [
  makeRow("notes", "note-smoke-1", OWNED_SCOPE, { digest: "sha256-smoke-1" }),
  makeRow("audit_events", "evt-smoke-1", OWNED_SCOPE, { digest: "sha256-smoke-2" }),
];

const UAT_SCOPE: InventoryRowScope = { kind: "uat", workspaceId: "ws-uat-shared" };
const smokeScope = (workspaceId: string, runId: string): InventoryRowScope => ({
  kind: "smoke",
  workspaceId,
  runId,
});

const UNRELATED_ROWS: readonly InventoryRow[] = [
  makeRow("notes", "note-live-1", { kind: "live" }, { digest: "sha256-live-1" }),
  makeRow("notes", "note-uat-1", UAT_SCOPE, { digest: "sha256-uat-1" }),
  makeRow("notes", "note-other-tenant-1", OWNED_SCOPE, {
    tenant: "tenant-beta",
    digest: "sha256-other-tenant",
  }),
  makeRow("notes", "note-other-run-1", smokeScope(TARGET.workspaceId, "run-99"), {
    digest: "sha256-other-run",
  }),
  makeRow("notes", "note-other-ws-1", smokeScope("ws-smoke-2", TARGET.runId), {
    digest: "sha256-other-ws",
  }),
  makeRow("notes", "note-other-app-1", OWNED_SCOPE, {
    application: "billing",
    digest: "sha256-other-app",
  }),
];

const BEFORE_SNAPSHOT: readonly InventoryRow[] = [...OWNED_ROWS, ...UNRELATED_ROWS];

function digestFixture(mutate: boolean) {
  const live = { ...makeRow("notes", "shared", { kind: "live" }), digest: "original" };
  return {
    target: TARGET,
    before: async () => [...OWNED_ROWS, live],
    after: async () => {
      if (mutate) live.digest = "changed";
      return [live];
    },
  };
}

export { TARGET, OWNED_ROWS, UNRELATED_ROWS, BEFORE_SNAPSHOT, makeRow, digestFixture };
