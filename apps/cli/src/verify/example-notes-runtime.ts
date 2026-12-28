import {
  EXAMPLE_LIVE_SCOPE,
  EXAMPLE_NOTES_APP,
  EXAMPLE_NOTES_TENANT,
  EXAMPLE_OTHER_SMOKE_SCOPE,
  EXAMPLE_OTHER_TENANT,
  EXAMPLE_SMOKE_SCOPE,
  EXAMPLE_UAT_SCOPE,
} from "./example-notes-data.ts";
import type {
  QueuePropagationEvidence,
  QueuePropagationMessage,
  QueuePropagationProbe,
  QueueScope,
} from "./queue.ts";
import type { CapturedReceipt, ReceiptPartition } from "./receipts.ts";
import type { RoleScopedProbeCase, RoleScopedProbeOutcome, RoleWorkspaceScope } from "./roles.ts";

interface NoteRecord {
  readonly id: string;
  readonly tenant: string;
  readonly scopeKey: string;
  readonly body: string;
}

function formatScopeKey(scope: RoleWorkspaceScope): string {
  if (scope.kind === "live") return JSON.stringify(["live"]);
  if (scope.kind === "uat") return JSON.stringify(["uat", scope.workspaceId]);
  return JSON.stringify(["smoke", scope.workspaceId, scope.runId]);
}

function createSeededNotesRecords(): NoteRecord[] {
  return [
    {
      id: "seed-live-1",
      tenant: EXAMPLE_NOTES_TENANT,
      scopeKey: formatScopeKey(EXAMPLE_LIVE_SCOPE),
      body: "Garden live opening hours",
    },
    {
      id: "seed-uat-1",
      tenant: EXAMPLE_NOTES_TENANT,
      scopeKey: formatScopeKey(EXAMPLE_UAT_SCOPE),
      body: "Shared UAT planning checklist",
    },
    {
      id: "seed-smoke-1",
      tenant: EXAMPLE_NOTES_TENANT,
      scopeKey: formatScopeKey(EXAMPLE_SMOKE_SCOPE),
      body: "Automated smoke probe note",
    },
    {
      id: "seed-smoke-2",
      tenant: EXAMPLE_NOTES_TENANT,
      scopeKey: formatScopeKey(EXAMPLE_OTHER_SMOKE_SCOPE),
      body: "Secondary smoke run note",
    },
    {
      id: "seed-orchard-1",
      tenant: EXAMPLE_OTHER_TENANT,
      scopeKey: formatScopeKey(EXAMPLE_UAT_SCOPE),
      body: "Orchard tenant note",
    },
  ];
}

function scopesMatch(
  actorScope: RoleWorkspaceScope,
  targetScope: RoleWorkspaceScope,
  ignoreSmokeRunId: boolean,
): boolean {
  if (actorScope.kind !== targetScope.kind) return false;
  if (actorScope.kind === "live") return true;
  if (actorScope.kind === "uat" && targetScope.kind === "uat") {
    return actorScope.workspaceId === targetScope.workspaceId;
  }
  if (actorScope.kind === "smoke" && targetScope.kind === "smoke") {
    if (actorScope.workspaceId !== targetScope.workspaceId) return false;
    return ignoreSmokeRunId ? true : actorScope.runId === targetScope.runId;
  }
  return false;
}

function roleCanPerform(
  role: string,
  operation: "read" | "write",
  targetScope: RoleWorkspaceScope,
): boolean {
  if (operation === "read") {
    return role === "viewer" || role === "editor" || role === "smoke_runner";
  }
  if (targetScope.kind === "live") return false;
  return role === "editor" || role === "smoke_runner";
}

export function createNotesRoleProbe(
  breakRoles: boolean,
): (request: RoleScopedProbeCase) => RoleScopedProbeOutcome {
  return (request) => {
    const records = createSeededNotesRecords();
    const tenantAllowed = request.actorTenant === request.targetTenant;
    const scopeAllowed = scopesMatch(request.actorScope, request.targetScope, breakRoles);
    const opAllowed = roleCanPerform(request.role, request.operation, request.targetScope);
    const allowed = tenantAllowed && scopeAllowed && opAllowed;

    if (!allowed) {
      return {
        caseId: request.id,
        operation: request.operation,
        decision: "denied",
        targetTenant: request.targetTenant,
        targetScope: request.targetScope,
        mutated: false,
      };
    }

    const targetKey = formatScopeKey(request.targetScope);
    if (request.operation === "write") {
      records.push({
        id: `written-${request.id}`,
        tenant: request.targetTenant,
        scopeKey: targetKey,
        body: `Note by ${request.actor}`,
      });
      return {
        caseId: request.id,
        operation: "write",
        decision: "allowed",
        targetTenant: request.targetTenant,
        targetScope: request.targetScope,
        mutated: true,
      };
    }

    const visible = records.filter(
      (record) => record.tenant === request.targetTenant && record.scopeKey === targetKey,
    );
    return {
      caseId: request.id,
      operation: "read",
      decision: visible.length > 0 ? "allowed" : "denied",
      targetTenant: request.targetTenant,
      targetScope: request.targetScope,
      mutated: false,
    };
  };
}

interface QueuedNoteJob {
  readonly tenant: string;
  readonly scope: QueueScope;
  readonly messageId: string;
}

export function createNotesQueueProbe(breakQueue: boolean): QueuePropagationProbe {
  return {
    roundTrip(message: QueuePropagationMessage): QueuePropagationEvidence {
      const inMemoryQueue: QueuedNoteJob[] = [
        {
          tenant: message.tenant,
          scope: message.scope,
          messageId: message.messageId,
        },
      ];
      const job = inMemoryQueue.shift();
      if (job === undefined) {
        throw new Error("Empty in-memory queue");
      }
      const workerScope: QueueScope =
        breakQueue && job.scope.kind === "smoke" ? { kind: "live" } : job.scope;
      return {
        tenant: job.tenant,
        scope: workerScope,
        messageId: job.messageId,
        deliveryId: `notes-delivery-${job.messageId}`,
      };
    },
  };
}

function partitionsMatch(a: ReceiptPartition, b: ReceiptPartition): boolean {
  if (a.application !== b.application || a.tenant !== b.tenant) return false;
  if (a.kind !== b.kind || a.workspaceId !== b.workspaceId) return false;
  if (a.kind === "smoke" && b.kind === "smoke") return a.runId === b.runId;
  return true;
}

function dispatchNotesFakeNotifications(): readonly CapturedReceipt[] {
  const captured: CapturedReceipt[] = [];
  const smokePartition: ReceiptPartition = {
    application: EXAMPLE_NOTES_APP,
    tenant: EXAMPLE_NOTES_TENANT,
    kind: "smoke",
    workspaceId: EXAMPLE_SMOKE_SCOPE.workspaceId,
    runId: EXAMPLE_SMOKE_SCOPE.runId,
  };
  const uatPartition: ReceiptPartition = {
    application: EXAMPLE_NOTES_APP,
    tenant: EXAMPLE_NOTES_TENANT,
    kind: "uat",
    workspaceId: EXAMPLE_UAT_SCOPE.workspaceId,
  };

  captured.push(
    {
      id: "rcpt-notes-uat-001",
      partition: uatPartition,
      provider: "email",
      operation: "send_note_digest",
      requestId: "notes-req-uat-001",
      outcome: "accepted",
      idempotencyKey: "idem-notes-uat-001",
      digest: "sha256:notes-uat-001",
    },
    {
      id: "rcpt-notes-wa-001",
      partition: smokePartition,
      provider: "whatsapp",
      operation: "send_note_alert",
      requestId: "notes-req-wa-001",
      outcome: "accepted",
      idempotencyKey: "idem-notes-wa-001",
      digest: "sha256:notes-wa-001",
    },
    {
      id: "rcpt-notes-email-001",
      partition: smokePartition,
      provider: "email",
      operation: "send_note_digest",
      requestId: "notes-req-email-001",
      outcome: "accepted",
      idempotencyKey: "idem-notes-email-001",
      digest: "sha256:notes-email-001",
    },
  );
  return captured;
}

export function createNotesReceiptReader(
  breakReceipts: boolean,
): (partition: ReceiptPartition) => readonly CapturedReceipt[] {
  return (partition) => {
    const allReceipts = dispatchNotesFakeNotifications();
    if (breakReceipts) {
      return allReceipts.filter(
        (receipt) =>
          receipt.partition.application === partition.application &&
          receipt.partition.tenant === partition.tenant,
      );
    }
    return allReceipts.filter((receipt) => partitionsMatch(receipt.partition, partition));
  };
}
