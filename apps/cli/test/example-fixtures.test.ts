import { describe, expect, it } from "vitest";
import { OWNERSHIP_CLEANUP_CHECK_ID } from "../src/verify/cleanup.ts";
import { executeVerify } from "../src/verify/command.ts";
import { createExampleAdapters } from "../src/verify/example-fixtures.ts";
import {
  cleanupNotesSmokeRun,
  createSeededNotesDatabase,
  EXAMPLE_CLEANUP_TARGET,
  EXAMPLE_LIVE_SCOPE,
  EXAMPLE_NOTES_APP,
  EXAMPLE_NOTES_TENANT,
  EXAMPLE_SMOKE_SCOPE,
  EXAMPLE_UAT_SCOPE,
} from "../src/verify/example-notes-data.ts";
import { createNotesRoleProbe } from "../src/verify/example-notes-runtime.ts";
import { DECLARED_TABLES_AND_GRANTS_CHECK_ID } from "../src/verify/grants.ts";
import { QUEUE_PROPAGATION_CHECK_ID } from "../src/verify/queue.ts";
import { FAKE_RECEIPT_INSPECTION_CHECK_ID } from "../src/verify/receipts.ts";
import { ROLE_SCOPED_READS_AND_WRITES_CHECK_ID } from "../src/verify/roles.ts";
import { createAdapterRunner } from "../src/verify/runner.ts";

const EXPECTED_CHECK_IDS = [
  DECLARED_TABLES_AND_GRANTS_CHECK_ID,
  ROLE_SCOPED_READS_AND_WRITES_CHECK_ID,
  QUEUE_PROPAGATION_CHECK_ID,
  FAKE_RECEIPT_INSPECTION_CHECK_ID,
  OWNERSHIP_CLEANUP_CHECK_ID,
] as const;

const BROKEN_SCENARIOS = [
  {
    id: DECLARED_TABLES_AND_GRANTS_CHECK_ID,
    expectedReason: "grant_violation",
  },
  {
    id: ROLE_SCOPED_READS_AND_WRITES_CHECK_ID,
    expectedReason: "isolation_violation",
  },
  {
    id: QUEUE_PROPAGATION_CHECK_ID,
    expectedReason: "queue_propagation_failure",
  },
  {
    id: FAKE_RECEIPT_INSPECTION_CHECK_ID,
    expectedReason: "receipt_mismatch",
  },
  {
    id: OWNERSHIP_CLEANUP_CHECK_ID,
    expectedReason: "ownership_violation",
  },
] as const;

describe("createExampleAdapters", () => {
  it("passes all five non-baseline synthetic notes checks when healthy", async () => {
    const adapters = createExampleAdapters();
    expect(adapters.map((adapter) => adapter.check.id)).toEqual([...EXPECTED_CHECK_IDS]);
    expect(adapters.every((adapter) => adapter.check.required)).toBe(true);

    const result = await executeVerify(createAdapterRunner(adapters), "json");
    expect(result.exitCode).toBe(0);
    expect(result.report.verdict).toBe("passed");
    expect(result.report.counts.registered).toBe(5);
    expect(result.report.counts.required).toBe(5);
    expect(result.report.counts.passed).toBe(5);
    expect(result.report.counts.failed).toBe(0);

    for (const entry of result.report.checks) {
      expect(entry.status).toBe("passed");
      expect(entry.checkedCount).toBeGreaterThan(0);
      expect(entry.violationCount).toBe(0);
      expect(entry.reasonCode).toBeNull();
    }
  });

  it("is deterministic and repeatable across repeated runs of the same adapters", async () => {
    const adapters = createExampleAdapters();
    const runner = createAdapterRunner(adapters);

    const first = await executeVerify(runner, "json");
    const second = await executeVerify(runner, "json");
    const fresh = await executeVerify(createAdapterRunner(createExampleAdapters()), "json");

    expect(second.output).toBe(first.output);
    expect(fresh.output).toBe(first.output);
    expect(second.report).toEqual(first.report);
  });

  it("keeps all five checks healthy when broken targets a different check ID", async () => {
    const result = await executeVerify(
      createAdapterRunner(createExampleAdapters("baseline-report-comparison")),
      "json",
    );

    expect(result.exitCode).toBe(0);
    expect(result.report.verdict).toBe("passed");
    expect(result.report.counts.passed).toBe(5);
    expect(result.report.counts.failed).toBe(0);
  });

  for (const scenario of BROKEN_SCENARIOS) {
    it(`introduces a real violation only for ${scenario.id}`, async () => {
      const result = await executeVerify(
        createAdapterRunner(createExampleAdapters(scenario.id)),
        "json",
      );

      expect(result.exitCode).toBe(1);
      expect(result.report.verdict).toBe("failed");
      expect(result.report.counts.passed).toBe(4);
      expect(result.report.counts.failed).toBe(1);

      const failedEntry = result.report.checks.find((entry) => entry.id === scenario.id);
      expect(failedEntry?.status).toBe("failed");
      expect(failedEntry?.reasonCode).toBe(scenario.expectedReason);
      expect(failedEntry?.violationCount).toBeGreaterThan(0);

      const otherEntries = result.report.checks.filter((entry) => entry.id !== scenario.id);
      expect(otherEntries).toHaveLength(4);
      for (const entry of otherEntries) {
        expect(entry.status).toBe("passed");
        expect(entry.violationCount).toBe(0);
      }
    });
  }

  it("evaluates role policy independently of the case expected field", () => {
    const probe = createNotesRoleProbe(false);

    const forgedLiveWrite = probe({
      id: "forged-live-write",
      application: EXAMPLE_NOTES_APP,
      actor: "rae",
      role: "editor",
      actorTenant: EXAMPLE_NOTES_TENANT,
      actorScope: EXAMPLE_LIVE_SCOPE,
      targetTenant: EXAMPLE_NOTES_TENANT,
      targetScope: EXAMPLE_LIVE_SCOPE,
      operation: "write",
      expected: "allow",
    });
    expect(forgedLiveWrite.decision).toBe("denied");
    expect(forgedLiveWrite.mutated).toBe(false);

    const forgedUatWrite = probe({
      id: "forged-uat-write",
      application: EXAMPLE_NOTES_APP,
      actor: "jo",
      role: "editor",
      actorTenant: EXAMPLE_NOTES_TENANT,
      actorScope: EXAMPLE_UAT_SCOPE,
      targetTenant: EXAMPLE_NOTES_TENANT,
      targetScope: EXAMPLE_UAT_SCOPE,
      operation: "write",
      expected: "deny",
    });
    expect(forgedUatWrite.decision).toBe("allowed");
    expect(forgedUatWrite.mutated).toBe(true);
  });

  it("deletes only owned smoke rows during cleanup and preserves live, UAT, and other runs", () => {
    const healthyDb = createSeededNotesDatabase();
    const removedHealthy = cleanupNotesSmokeRun(healthyDb, EXAMPLE_CLEANUP_TARGET, false);
    expect(removedHealthy).toBe(2);

    const remainingIds = healthyDb.snapshot().map((row) => row.rowId);
    expect(remainingIds).toEqual([
      "note-live-001",
      "note-uat-001",
      "note-smoke-002",
      "note-orchard-001",
    ]);

    const brokenDb = createSeededNotesDatabase();
    const removedBroken = cleanupNotesSmokeRun(brokenDb, EXAMPLE_CLEANUP_TARGET, true);
    expect(removedBroken).toBe(1);
    expect(brokenDb.snapshot().some((row) => row.rowId === "outbox-smoke-001")).toBe(true);
    expect(
      brokenDb
        .snapshot()
        .some(
          (row) =>
            row.scope.kind === "smoke" &&
            row.scope.workspaceId === EXAMPLE_SMOKE_SCOPE.workspaceId &&
            row.scope.runId === EXAMPLE_SMOKE_SCOPE.runId,
        ),
    ).toBe(true);
  });
});
