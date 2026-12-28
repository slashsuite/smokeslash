import type { VerifyCheckAdapter } from "./runner.ts";
import type { VerifyCheckResult } from "./types.ts";
import { isRecord } from "./validate.ts";

export const QUEUE_PROPAGATION_CHECK_ID = "queue-propagation";

export type QueueScope =
  | Readonly<{ kind: "live" }>
  | Readonly<{ kind: "uat"; workspaceId: string }>
  | Readonly<{ kind: "smoke"; workspaceId: string; runId: string }>;

export interface QueuePropagationMessage {
  readonly tenant: string;
  readonly scope: QueueScope;
  readonly messageId: string;
}

export interface QueuePropagationEvidence extends QueuePropagationMessage {
  readonly deliveryId: string;
}

type MaybePromise<T> = Promise<T> | T;
type ProbeResult = MaybePromise<QueuePropagationEvidence | null | undefined>;

export interface QueuePropagationProbe {
  roundTrip(message: QueuePropagationMessage): ProbeResult;
}

export interface InMemoryQueueProbeOptions {
  readonly deliver?: (
    message: QueuePropagationMessage,
    defaultEvidence: QueuePropagationEvidence,
  ) => ProbeResult;
}

export type QueuePropagationIssueCode =
  | "invalid_input"
  | "empty_coverage"
  | "missing_scope_coverage"
  | "malformed_target"
  | "probe_execution_error"
  | "missing_evidence"
  | "malformed_evidence"
  | "tenant_mismatch"
  | "scope_kind_mismatch"
  | "workspace_mismatch"
  | "run_mismatch"
  | "message_mismatch"
  | "replayed_evidence";

export interface QueuePropagationInput {
  readonly targets: readonly QueuePropagationMessage[];
  readonly probe: QueuePropagationProbe;
  readonly required?: boolean;
}

export interface QueuePropagationEvaluation {
  readonly passed: boolean;
  readonly checkedCount: number;
  readonly violationCount: number;
  readonly issues: readonly QueuePropagationIssueCode[];
  readonly result: VerifyCheckResult;
}

const REQUIRED_SCOPE_KINDS: readonly QueueScope["kind"][] = ["live", "uat", "smoke"];

function isValidToken(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.trim() === value && value.isWellFormed()
  );
}

function parseSmokeScope(raw: Record<string, unknown>, keyCount: number): QueueScope | null {
  if (keyCount !== 3 || !isValidToken(raw.workspaceId) || !isValidToken(raw.runId)) return null;
  return Object.freeze({ kind: "smoke", workspaceId: raw.workspaceId, runId: raw.runId });
}

function parseScope(raw: unknown): QueueScope | null {
  if (!isRecord(raw) || Array.isArray(raw)) return null;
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

function cloneScope(scope: QueueScope): QueueScope {
  if (scope.kind === "live") return Object.freeze({ kind: "live" });
  if (scope.kind === "uat") return Object.freeze({ kind: "uat", workspaceId: scope.workspaceId });
  return Object.freeze({ kind: "smoke", workspaceId: scope.workspaceId, runId: scope.runId });
}

function cloneMessage(message: QueuePropagationMessage): QueuePropagationMessage {
  return Object.freeze({
    tenant: message.tenant,
    scope: cloneScope(message.scope),
    messageId: message.messageId,
  });
}

function parseTarget(raw: unknown): QueuePropagationMessage | null {
  try {
    if (!isRecord(raw) || Array.isArray(raw)) return null;
    if (!isValidToken(raw.tenant) || !isValidToken(raw.messageId)) return null;
    const scope = parseScope(raw.scope);
    return scope === null
      ? null
      : Object.freeze({ tenant: raw.tenant, scope, messageId: raw.messageId });
  } catch {
    return null;
  }
}

function parseEvidence(raw: unknown): QueuePropagationEvidence | null {
  try {
    if (!isRecord(raw) || Array.isArray(raw)) return null;
    if (
      !isValidToken(raw.tenant) ||
      !isValidToken(raw.messageId) ||
      !isValidToken(raw.deliveryId)
    ) {
      return null;
    }
    const scope = parseScope(raw.scope);
    if (scope === null) return null;
    return Object.freeze({
      tenant: raw.tenant,
      scope,
      messageId: raw.messageId,
      deliveryId: raw.deliveryId,
    });
  } catch {
    return null;
  }
}

function compareScopes(
  expected: QueueScope,
  actual: QueueScope,
  issues: QueuePropagationIssueCode[],
): void {
  if (expected.kind !== actual.kind) {
    issues.push("scope_kind_mismatch");
    return;
  }
  if (expected.kind === "uat" && actual.kind === "uat") {
    if (expected.workspaceId !== actual.workspaceId) issues.push("workspace_mismatch");
    return;
  }
  if (expected.kind === "smoke" && actual.kind === "smoke") {
    if (expected.workspaceId !== actual.workspaceId) issues.push("workspace_mismatch");
    if (expected.runId !== actual.runId) issues.push("run_mismatch");
  }
}

function correlateEvidence(
  expected: QueuePropagationMessage,
  evidence: QueuePropagationEvidence,
  seenEvidenceMessageIds: Set<string>,
  seenDeliveryIds: Set<string>,
): readonly QueuePropagationIssueCode[] {
  const issues: QueuePropagationIssueCode[] = [];
  if (seenDeliveryIds.has(evidence.deliveryId) || seenEvidenceMessageIds.has(evidence.messageId)) {
    issues.push("replayed_evidence");
  }
  seenDeliveryIds.add(evidence.deliveryId);
  seenEvidenceMessageIds.add(evidence.messageId);

  if (evidence.tenant !== expected.tenant) issues.push("tenant_mismatch");
  compareScopes(expected.scope, evidence.scope, issues);
  if (evidence.messageId !== expected.messageId) issues.push("message_mismatch");
  return issues;
}

function buildEvaluation(
  checkedCount: number,
  issues: readonly QueuePropagationIssueCode[],
): QueuePropagationEvaluation {
  const violationCount = issues.length;
  const result: VerifyCheckResult =
    violationCount === 0
      ? { id: QUEUE_PROPAGATION_CHECK_ID, status: "passed", checkedCount }
      : {
          id: QUEUE_PROPAGATION_CHECK_ID,
          status: "failed",
          reasonCode: "queue_propagation_failure",
          checkedCount,
          violationCount,
        };
  return { passed: violationCount === 0, checkedCount, violationCount, issues, result };
}

function isValidInput(input: QueuePropagationInput): boolean {
  try {
    return (
      isRecord(input) &&
      Array.isArray(input.targets) &&
      isRecord(input.probe) &&
      typeof input.probe.roundTrip === "function"
    );
  } catch {
    return false;
  }
}

type ProbeOutcome =
  | { readonly ok: true; readonly raw: unknown }
  | { readonly ok: false; readonly issue: "probe_execution_error" };

async function invokeProbe(
  probe: QueuePropagationProbe,
  target: QueuePropagationMessage,
): Promise<ProbeOutcome> {
  try {
    return { ok: true, raw: await probe.roundTrip(cloneMessage(target)) };
  } catch {
    return { ok: false, issue: "probe_execution_error" };
  }
}

function evaluateOutcome(
  target: QueuePropagationMessage,
  outcome: ProbeOutcome,
  seenEvidenceMessageIds: Set<string>,
  seenDeliveryIds: Set<string>,
): readonly QueuePropagationIssueCode[] {
  if (!outcome.ok) return [outcome.issue];
  if (outcome.raw === null || outcome.raw === undefined) return ["missing_evidence"];
  const evidence = parseEvidence(outcome.raw);
  if (evidence === null) return ["malformed_evidence"];
  return correlateEvidence(target, evidence, seenEvidenceMessageIds, seenDeliveryIds);
}

export function createInMemoryQueueProbe(
  options?: InMemoryQueueProbeOptions,
): QueuePropagationProbe {
  const queue: QueuePropagationMessage[] = [];
  const seenMessageIds = new Set<string>();
  let sequence = 0;

  return {
    async roundTrip(message: QueuePropagationMessage) {
      queue.push(cloneMessage(message));
      const dequeued = queue.shift();
      if (dequeued === undefined) return null;
      const replayed = seenMessageIds.has(dequeued.messageId);
      seenMessageIds.add(dequeued.messageId);
      sequence += 1;
      const defaultEvidence: QueuePropagationEvidence = Object.freeze({
        tenant: dequeued.tenant,
        scope: cloneScope(dequeued.scope),
        messageId: dequeued.messageId,
        deliveryId: `delivery-${sequence}`,
      });
      if (options?.deliver !== undefined) {
        return await options.deliver(dequeued, defaultEvidence);
      }
      return replayed ? null : defaultEvidence;
    },
  };
}

export async function evaluateQueuePropagation(
  input: QueuePropagationInput,
): Promise<QueuePropagationEvaluation> {
  if (!isValidInput(input)) return buildEvaluation(0, ["invalid_input"]);
  if (input.targets.length === 0) return buildEvaluation(0, ["empty_coverage"]);

  const issues: QueuePropagationIssueCode[] = [];
  const coveredKinds = new Set<QueueScope["kind"]>();
  const seenTargetMessageIds = new Set<string>();
  const executableTargets: QueuePropagationMessage[] = [];
  let checkedCount = 0;

  for (const rawTarget of input.targets) {
    const target = parseTarget(rawTarget);
    if (target === null) {
      issues.push("malformed_target");
      continue;
    }
    coveredKinds.add(target.scope.kind);
    checkedCount += 1;
    if (seenTargetMessageIds.has(target.messageId)) {
      issues.push("replayed_evidence");
      continue;
    }
    seenTargetMessageIds.add(target.messageId);
    executableTargets.push(target);
  }

  const outcomes = await Promise.all(
    executableTargets.map((target) => invokeProbe(input.probe, target)),
  );
  const seenEvidenceMessageIds = new Set<string>();
  const seenDeliveryIds = new Set<string>();
  for (const [index, target] of executableTargets.entries()) {
    const outcome = outcomes[index];
    if (outcome !== undefined) {
      issues.push(...evaluateOutcome(target, outcome, seenEvidenceMessageIds, seenDeliveryIds));
    }
  }

  for (const kind of REQUIRED_SCOPE_KINDS) {
    if (!coveredKinds.has(kind)) issues.push("missing_scope_coverage");
  }
  return buildEvaluation(checkedCount, issues);
}

export function createQueuePropagationAdapter(input: QueuePropagationInput): VerifyCheckAdapter {
  let required = true;
  try {
    if (isRecord(input) && typeof input.required === "boolean") required = input.required;
  } catch {
    required = true;
  }
  return {
    check: { id: QUEUE_PROPAGATION_CHECK_ID, required },
    run: async () => (await evaluateQueuePropagation(input)).result,
  };
}
