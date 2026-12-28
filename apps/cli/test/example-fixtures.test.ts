import { describe, expect, it } from "vitest";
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
import { createAdapterRunner } from "../src/verify/runner.ts";

describe("createExampleAdapters", () => {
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
