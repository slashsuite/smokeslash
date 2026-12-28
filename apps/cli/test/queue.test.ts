import { createInMemoryQueueProbe, type InMemoryQueueProbeOptions } from "./queue-fixtures.ts";
import { describe, expect, it } from "vitest";
import { executeVerify } from "../src/verify/command.ts";
import {
  QUEUE_PROPAGATION_CHECK_ID,
  createQueuePropagationAdapter,
  evaluateQueuePropagation,
  type QueuePropagationEvaluation,
  type QueuePropagationEvidence,
  type QueuePropagationInput,
  type QueuePropagationIssueCode,
  type QueuePropagationMessage,
  type QueuePropagationProbe,
  type QueueScope,
} from "../src/verify/queue.ts";
import { createAdapterRunner } from "../src/verify/runner.ts";

function createSyntheticTargets(): readonly QueuePropagationMessage[] {
  return [
    { tenant: "tenant-alpha", scope: { kind: "live" }, messageId: "msg-live-1" },
    {
      tenant: "tenant-alpha",
      scope: { kind: "uat", workspaceId: "ws-uat-shared" },
      messageId: "msg-uat-1",
    },
    {
      tenant: "tenant-alpha",
      scope: { kind: "smoke", workspaceId: "ws-smoke-1", runId: "run-smoke-1" },
      messageId: "msg-smoke-1",
    },
  ];
}

describe("queue propagation adapter", () => {
  it("passes synthetic live, UAT, and smoke round-trips and rejects replayed runs", async () => {
    const targets = createSyntheticTargets();
    const evaluation: QueuePropagationEvaluation = await evaluateQueuePropagation({
      targets,
      probe: createInMemoryQueueProbe(),
    });
    expect(evaluation).toEqual({
      passed: true,
      checkedCount: 3,
      violationCount: 0,
      issues: [],
      result: { id: QUEUE_PROPAGATION_CHECK_ID, status: "passed", checkedCount: 3 },
    });

    const adapter = createQueuePropagationAdapter({ targets, probe: createInMemoryQueueProbe() });
    expect(adapter.check).toEqual({ id: "queue-propagation", required: true });

    const human = await executeVerify(createAdapterRunner([adapter]), "human");
    const json = await executeVerify(
      createAdapterRunner([
        createQueuePropagationAdapter({ targets, probe: createInMemoryQueueProbe() }),
      ]),
      "json",
    );
    expect(human.exitCode).toBe(0);
    expect(human.output).toContain("queue-propagation [required] passed (checked=3)");
    expect(json.exitCode).toBe(0);
    expect(json.report.checks[0]?.status).toBe("passed");
    expect(json.report.checks[0]?.checkedCount).toBe(3);

    const replayedRun = await executeVerify(createAdapterRunner([adapter]), "json");
    expect(replayedRun.exitCode).toBe(1);
    expect(replayedRun.report.checks[0]?.reasonCode).toBe("queue_propagation_failure");
  });

  it("supports multiple tenants and smoke runs when all correlations hold", async () => {
    const targets: readonly QueuePropagationMessage[] = [
      ...createSyntheticTargets(),
      {
        tenant: "tenant-beta",
        scope: { kind: "smoke", workspaceId: "ws-smoke-2", runId: "run-smoke-2" },
        messageId: "msg-smoke-2",
      },
    ];
    const evaluation = await evaluateQueuePropagation({
      targets,
      probe: createInMemoryQueueProbe(),
    });
    expect(evaluation.passed).toBe(true);
    expect(evaluation.checkedCount).toBe(4);
  });

  it("rejects empty coverage and missing required scope kinds", async () => {
    const empty = await evaluateQueuePropagation({
      targets: [],
      probe: createInMemoryQueueProbe(),
    });
    expect(empty.passed).toBe(false);
    expect(empty.issues).toEqual(["empty_coverage"]);
    expect(empty.result).toEqual({
      id: "queue-propagation",
      status: "failed",
      reasonCode: "queue_propagation_failure",
      checkedCount: 0,
      violationCount: 1,
    });

    const partialKinds: readonly QueueScope["kind"][] = ["smoke", "uat", "live"];
    const partials = await Promise.all(
      partialKinds.map((omitted) =>
        evaluateQueuePropagation({
          targets: createSyntheticTargets().filter((t) => t.scope.kind !== omitted),
          probe: createInMemoryQueueProbe(),
        }),
      ),
    );
    for (const partial of partials) {
      expect(partial.passed).toBe(false);
      expect(partial.issues).toEqual(["missing_scope_coverage"]);
    }
  });

  it("rejects missing evidence and tenant, scope, workspace, run, and message mismatches", async () => {
    const missingOptions: InMemoryQueueProbeOptions = {
      deliver: (message, evidence) => (message.scope.kind === "smoke" ? null : evidence),
    };
    const missing = await evaluateQueuePropagation({
      targets: createSyntheticTargets(),
      probe: createInMemoryQueueProbe(missingOptions),
    });
    expect(missing.passed).toBe(false);
    expect(missing.issues).toEqual(["missing_evidence"]);

    const cases: readonly {
      readonly expectedIssue: QueuePropagationIssueCode;
      readonly mutate: (
        message: QueuePropagationMessage,
        evidence: QueuePropagationEvidence,
      ) => QueuePropagationEvidence;
    }[] = [
      {
        expectedIssue: "tenant_mismatch",
        mutate: (m, e) => (m.scope.kind === "uat" ? { ...e, tenant: "tenant-leaked" } : e),
      },
      {
        expectedIssue: "scope_kind_mismatch",
        mutate: (m, e) => (m.scope.kind === "smoke" ? { ...e, scope: { kind: "live" } } : e),
      },
      {
        expectedIssue: "workspace_mismatch",
        mutate: (m, e) =>
          m.scope.kind === "uat" ? { ...e, scope: { kind: "uat", workspaceId: "ws-wrong" } } : e,
      },
      {
        expectedIssue: "workspace_mismatch",
        mutate: (m, e) =>
          m.scope.kind === "smoke"
            ? { ...e, scope: { kind: "smoke", workspaceId: "ws-wrong", runId: "run-smoke-1" } }
            : e,
      },
      {
        expectedIssue: "run_mismatch",
        mutate: (m, e) =>
          m.scope.kind === "smoke"
            ? { ...e, scope: { kind: "smoke", workspaceId: "ws-smoke-1", runId: "run-wrong" } }
            : e,
      },
      {
        expectedIssue: "message_mismatch",
        mutate: (m, e) => (m.scope.kind === "live" ? { ...e, messageId: "msg-different" } : e),
      },
    ];

    const results = await Promise.all(
      cases.map((testCase) =>
        evaluateQueuePropagation({
          targets: createSyntheticTargets(),
          probe: createInMemoryQueueProbe({ deliver: testCase.mutate }),
        }),
      ),
    );
    for (const [index, evaluation] of results.entries()) {
      expect(evaluation.passed).toBe(false);
      expect(evaluation.issues).toEqual([cases[index]!.expectedIssue]);
      expect(evaluation.result.status).toBe("failed");
      expect(evaluation.violationCount).toBe(1);
    }
  });

  it("rejects replayed delivery ids, replayed evidence objects, and duplicate targets", async () => {
    const reusedDelivery = await evaluateQueuePropagation({
      targets: createSyntheticTargets(),
      probe: createInMemoryQueueProbe({
        deliver: (_m, e) => ({ ...e, deliveryId: "delivery-constant" }),
      }),
    });
    expect(reusedDelivery.passed).toBe(false);
    expect(reusedDelivery.issues).toEqual(["replayed_evidence", "replayed_evidence"]);

    let cachedFirst: QueuePropagationEvidence | null = null;
    const replayedEvidence = await evaluateQueuePropagation({
      targets: createSyntheticTargets(),
      probe: createInMemoryQueueProbe({
        deliver: (m, e) => {
          if (m.scope.kind === "live") {
            cachedFirst = e;
            return e;
          }
          return m.scope.kind === "smoke" ? cachedFirst : e;
        },
      }),
    });
    expect(replayedEvidence.passed).toBe(false);
    expect(replayedEvidence.issues).toContain("replayed_evidence");
    expect(replayedEvidence.issues).toContain("scope_kind_mismatch");
    expect(replayedEvidence.issues).toContain("message_mismatch");

    const duplicateTargetIds = await evaluateQueuePropagation({
      targets: [
        ...createSyntheticTargets(),
        {
          tenant: "tenant-alpha",
          scope: { kind: "smoke", workspaceId: "ws-smoke-1", runId: "run-smoke-2" },
          messageId: "msg-smoke-1",
        },
      ],
      probe: createInMemoryQueueProbe(),
    });
    expect(duplicateTargetIds.passed).toBe(false);
    expect(duplicateTargetIds.issues).toEqual(["replayed_evidence"]);
  });

  it("rejects malformed targets, malformed evidence, invalid input, and extra scope keys", async () => {
    const malformedTarget = await evaluateQueuePropagation({
      targets: [
        {
          tenant: "tenant-alpha",
          // @ts-expect-error: runtime validation test for extra key on live scope
          scope: { kind: "live", workspaceId: "ws-leaked" },
          messageId: "msg-live-bad",
        },
        ...createSyntheticTargets().slice(1),
      ],
      probe: createInMemoryQueueProbe(),
    });
    expect(malformedTarget.passed).toBe(false);
    expect(malformedTarget.issues).toContain("malformed_target");
    expect(malformedTarget.issues).toContain("missing_scope_coverage");

    const throwingGetterProbe: QueuePropagationProbe = {
      roundTrip: () =>
        // @ts-expect-error: runtime validation test for throwing getter in evidence
        Object.defineProperty({}, "tenant", {
          enumerable: true,
          get() {
            throw new Error("secret://getter-credential");
          },
        }),
    };
    const getterFailure = await evaluateQueuePropagation({
      targets: createSyntheticTargets(),
      probe: throwingGetterProbe,
    });
    expect(getterFailure.passed).toBe(false);
    expect(getterFailure.issues).toEqual([
      "malformed_evidence",
      "malformed_evidence",
      "malformed_evidence",
    ]);

    // @ts-expect-error: runtime validation test for null input
    const invalidInput: QueuePropagationInput = null;
    const invalidResult = await evaluateQueuePropagation(invalidInput);
    expect(invalidResult.passed).toBe(false);
    expect(invalidResult.issues).toEqual(["invalid_input"]);
  });

  it("catches probe errors and mutation attempts without leaking diagnostic strings", async () => {
    const throwingProbe: QueuePropagationProbe = {
      roundTrip: (message) => {
        if (message.scope.kind === "smoke") {
          throw new Error("failed to publish to amqp://admin:super-secret-pass@prod/vhost");
        }
        return { ...message, deliveryId: `delivery-${message.messageId}` };
      },
    };
    const adapter = createQueuePropagationAdapter({
      targets: createSyntheticTargets(),
      probe: throwingProbe,
      required: false,
    });
    expect(adapter.check).toEqual({ id: "queue-propagation", required: false });

    const human = await executeVerify(createAdapterRunner([adapter]), "human");
    const json = await executeVerify(createAdapterRunner([adapter]), "json");
    expect(human.exitCode).toBe(1);
    expect(human.report.checks[0]?.reasonCode).toBe("queue_propagation_failure");
    expect(human.output).not.toContain("super-secret-pass");
    expect(human.output).not.toContain("failed to publish");
    expect(json.output).not.toContain("super-secret-pass");

    const mutatingProbe: QueuePropagationProbe = {
      roundTrip: (message) => {
        // @ts-expect-error: runtime test verifying frozen message cannot be mutated
        message.tenant = "tenant-mutated";
        return { ...message, deliveryId: `delivery-${message.messageId}` };
      },
    };
    const mutationResult = await evaluateQueuePropagation({
      targets: createSyntheticTargets(),
      probe: mutatingProbe,
    });
    expect(mutationResult.passed).toBe(false);
    expect(mutationResult.issues).toEqual([
      "probe_execution_error",
      "probe_execution_error",
      "probe_execution_error",
    ]);
  });
});
