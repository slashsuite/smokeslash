import { createOwnershipCleanupAdapter, OWNERSHIP_CLEANUP_CHECK_ID } from "./cleanup.ts";
import {
  cleanupNotesSmokeRun,
  createSeededNotesDatabase,
  EXAMPLE_CLEANUP_TARGET,
  EXAMPLE_LIVE_SCOPE,
  EXAMPLE_NOTES_APP,
  EXAMPLE_NOTES_TENANT,
  EXAMPLE_OTHER_SMOKE_SCOPE,
  EXAMPLE_OTHER_TENANT,
  EXAMPLE_RUNTIME_ROLE,
  EXAMPLE_SMOKE_SCOPE,
  EXAMPLE_UAT_SCOPE,
  inspectNotesCatalogMetadata,
} from "./example-notes-data.ts";
import {
  createNotesQueueProbe,
  createNotesReceiptReader,
  createNotesRoleProbe,
} from "./example-notes-runtime.ts";
import {
  createDeclaredTablesAndGrantsAdapter,
  DECLARED_TABLES_AND_GRANTS_CHECK_ID,
  type DeclaredTableRequirement,
} from "./grants.ts";
import {
  createQueuePropagationAdapter,
  QUEUE_PROPAGATION_CHECK_ID,
  type QueuePropagationMessage,
} from "./queue.ts";
import {
  createFakeReceiptInspectionAdapter,
  FAKE_RECEIPT_INSPECTION_CHECK_ID,
  type ExpectedReceipt,
  type ReceiptPartition,
} from "./receipts.ts";
import {
  createRoleScopedReadsAndWritesAdapter,
  ROLE_SCOPED_READS_AND_WRITES_CHECK_ID,
  type RoleScopedProbeCase,
} from "./roles.ts";
import type { VerifyCheckAdapter } from "./runner.ts";

const DECLARED_NOTES_TABLES: readonly DeclaredTableRequirement[] = [
  {
    schema: "public",
    table: "notes",
    kind: "protected",
    allowedPrivileges: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  },
  {
    schema: "public",
    table: "note_outbox",
    kind: "protected",
    allowedPrivileges: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  },
  {
    schema: "public",
    table: "workspace_runs",
    kind: "lifecycle",
    allowedPrivileges: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  },
  {
    schema: "public",
    table: "note_categories",
    kind: "exempted",
    allowedPrivileges: ["SELECT"],
  },
];

const ROLE_PROBE_CASES: readonly RoleScopedProbeCase[] = [
  {
    id: "live-read-allow",
    application: EXAMPLE_NOTES_APP,
    actor: "rae",
    role: "viewer",
    actorTenant: EXAMPLE_NOTES_TENANT,
    actorScope: EXAMPLE_LIVE_SCOPE,
    targetTenant: EXAMPLE_NOTES_TENANT,
    targetScope: EXAMPLE_LIVE_SCOPE,
    operation: "read",
    expected: "allow",
  },
  {
    id: "live-write-deny",
    application: EXAMPLE_NOTES_APP,
    actor: "rae",
    role: "editor",
    actorTenant: EXAMPLE_NOTES_TENANT,
    actorScope: EXAMPLE_LIVE_SCOPE,
    targetTenant: EXAMPLE_NOTES_TENANT,
    targetScope: EXAMPLE_LIVE_SCOPE,
    operation: "write",
    expected: "deny",
  },
  {
    id: "uat-read-allow",
    application: EXAMPLE_NOTES_APP,
    actor: "jo",
    role: "editor",
    actorTenant: EXAMPLE_NOTES_TENANT,
    actorScope: EXAMPLE_UAT_SCOPE,
    targetTenant: EXAMPLE_NOTES_TENANT,
    targetScope: EXAMPLE_UAT_SCOPE,
    operation: "read",
    expected: "allow",
  },
  {
    id: "uat-write-allow",
    application: EXAMPLE_NOTES_APP,
    actor: "jo",
    role: "editor",
    actorTenant: EXAMPLE_NOTES_TENANT,
    actorScope: EXAMPLE_UAT_SCOPE,
    targetTenant: EXAMPLE_NOTES_TENANT,
    targetScope: EXAMPLE_UAT_SCOPE,
    operation: "write",
    expected: "allow",
  },
  {
    id: "live-from-smoke-read-deny",
    application: EXAMPLE_NOTES_APP,
    actor: "smoke-bot",
    role: "smoke_runner",
    actorTenant: EXAMPLE_NOTES_TENANT,
    actorScope: EXAMPLE_SMOKE_SCOPE,
    targetTenant: EXAMPLE_NOTES_TENANT,
    targetScope: EXAMPLE_LIVE_SCOPE,
    operation: "read",
    expected: "deny",
  },
  {
    id: "uat-from-smoke-read-deny",
    application: EXAMPLE_NOTES_APP,
    actor: "smoke-bot",
    role: "smoke_runner",
    actorTenant: EXAMPLE_NOTES_TENANT,
    actorScope: EXAMPLE_SMOKE_SCOPE,
    targetTenant: EXAMPLE_NOTES_TENANT,
    targetScope: EXAMPLE_UAT_SCOPE,
    operation: "read",
    expected: "deny",
  },
  {
    id: "smoke-read-allow",
    application: EXAMPLE_NOTES_APP,
    actor: "smoke-bot",
    role: "smoke_runner",
    actorTenant: EXAMPLE_NOTES_TENANT,
    actorScope: EXAMPLE_SMOKE_SCOPE,
    targetTenant: EXAMPLE_NOTES_TENANT,
    targetScope: EXAMPLE_SMOKE_SCOPE,
    operation: "read",
    expected: "allow",
  },
  {
    id: "smoke-write-allow",
    application: EXAMPLE_NOTES_APP,
    actor: "smoke-bot",
    role: "smoke_runner",
    actorTenant: EXAMPLE_NOTES_TENANT,
    actorScope: EXAMPLE_SMOKE_SCOPE,
    targetTenant: EXAMPLE_NOTES_TENANT,
    targetScope: EXAMPLE_SMOKE_SCOPE,
    operation: "write",
    expected: "allow",
  },
  {
    id: "smoke-cross-run-write-deny",
    application: EXAMPLE_NOTES_APP,
    actor: "smoke-bot",
    role: "smoke_runner",
    actorTenant: EXAMPLE_NOTES_TENANT,
    actorScope: EXAMPLE_OTHER_SMOKE_SCOPE,
    targetTenant: EXAMPLE_NOTES_TENANT,
    targetScope: EXAMPLE_SMOKE_SCOPE,
    operation: "write",
    expected: "deny",
  },
  {
    id: "cross-tenant-read-deny",
    application: EXAMPLE_NOTES_APP,
    actor: "jo",
    role: "editor",
    actorTenant: EXAMPLE_OTHER_TENANT,
    actorScope: EXAMPLE_UAT_SCOPE,
    targetTenant: EXAMPLE_NOTES_TENANT,
    targetScope: EXAMPLE_UAT_SCOPE,
    operation: "read",
    expected: "deny",
  },
  {
    id: "smoke-to-live-write-deny",
    application: EXAMPLE_NOTES_APP,
    actor: "smoke-bot",
    role: "smoke_runner",
    actorTenant: EXAMPLE_NOTES_TENANT,
    actorScope: EXAMPLE_SMOKE_SCOPE,
    targetTenant: EXAMPLE_NOTES_TENANT,
    targetScope: EXAMPLE_LIVE_SCOPE,
    operation: "write",
    expected: "deny",
  },
];

const QUEUE_TARGETS: readonly QueuePropagationMessage[] = [
  {
    tenant: EXAMPLE_NOTES_TENANT,
    scope: EXAMPLE_LIVE_SCOPE,
    messageId: "notes-msg-live-001",
  },
  {
    tenant: EXAMPLE_NOTES_TENANT,
    scope: EXAMPLE_UAT_SCOPE,
    messageId: "notes-msg-uat-001",
  },
  {
    tenant: EXAMPLE_NOTES_TENANT,
    scope: EXAMPLE_SMOKE_SCOPE,
    messageId: "notes-msg-smoke-001",
  },
];

const EXPECTED_SMOKE_PARTITION: ReceiptPartition = {
  application: EXAMPLE_NOTES_APP,
  tenant: EXAMPLE_NOTES_TENANT,
  kind: "smoke",
  workspaceId: EXAMPLE_SMOKE_SCOPE.workspaceId,
  runId: EXAMPLE_SMOKE_SCOPE.runId,
};

const EXPECTED_SMOKE_RECEIPTS: readonly ExpectedReceipt[] = [
  {
    provider: "whatsapp",
    operation: "send_note_alert",
    requestId: "notes-req-wa-001",
    outcome: "accepted",
    idempotencyKey: "idem-notes-wa-001",
    digest: "sha256:notes-wa-001",
  },
  {
    provider: "email",
    operation: "send_note_digest",
    requestId: "notes-req-email-001",
    outcome: "accepted",
    idempotencyKey: "idem-notes-email-001",
    digest: "sha256:notes-email-001",
  },
];

export function createExampleAdapters(broken?: string): readonly VerifyCheckAdapter[] {
  const breakGrants = broken === DECLARED_TABLES_AND_GRANTS_CHECK_ID;
  const breakRoles = broken === ROLE_SCOPED_READS_AND_WRITES_CHECK_ID;
  const breakQueue = broken === QUEUE_PROPAGATION_CHECK_ID;
  const breakReceipts = broken === FAKE_RECEIPT_INSPECTION_CHECK_ID;
  const breakCleanup = broken === OWNERSHIP_CLEANUP_CHECK_ID;

  return [
    createDeclaredTablesAndGrantsAdapter({
      declaredTables: DECLARED_NOTES_TABLES,
      expectedRuntimeRole: EXAMPLE_RUNTIME_ROLE,
      readMetadata: () => inspectNotesCatalogMetadata(breakGrants),
    }),
    createRoleScopedReadsAndWritesAdapter({
      application: EXAMPLE_NOTES_APP,
      tenant: EXAMPLE_NOTES_TENANT,
      workspaces: {
        live: EXAMPLE_LIVE_SCOPE,
        uat: EXAMPLE_UAT_SCOPE,
        smoke: EXAMPLE_SMOKE_SCOPE,
      },
      cases: ROLE_PROBE_CASES,
      probe: createNotesRoleProbe(breakRoles),
    }),
    createQueuePropagationAdapter({
      targets: QUEUE_TARGETS,
      probe: createNotesQueueProbe(breakQueue),
    }),
    createFakeReceiptInspectionAdapter({
      partition: EXPECTED_SMOKE_PARTITION,
      expected: EXPECTED_SMOKE_RECEIPTS,
      readReceipts: createNotesReceiptReader(breakReceipts),
    }),
    {
      check: { id: OWNERSHIP_CLEANUP_CHECK_ID, required: true },
      run: () => {
        const db = createSeededNotesDatabase();
        const before = db.snapshot();
        cleanupNotesSmokeRun(db, EXAMPLE_CLEANUP_TARGET, breakCleanup);
        const after = db.snapshot();
        return createOwnershipCleanupAdapter({
          target: EXAMPLE_CLEANUP_TARGET,
          before,
          after,
        }).run();
      },
    },
  ];
}
