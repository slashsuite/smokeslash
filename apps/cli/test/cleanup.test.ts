import { run as runCli } from "../src/cli.ts";
import { describe, expect, it, vi } from "vitest";
import {
  OWNERSHIP_CLEANUP_CHECK_ID,
  createOwnershipCleanupAdapter,
  verifyOwnershipCleanup,
  type InventoryRow,
  type OwnershipCleanupCounts,
  type OwnershipCleanupEvaluation,
  type OwnershipCleanupInput,
  type OwnershipCleanupIssueCode,
  type SnapshotSource,
} from "../src/verify/cleanup.ts";
import { executeVerify } from "../src/verify/command.ts";
import { createAdapterRunner } from "../src/verify/runner.ts";

import {
  TARGET,
  OWNED_ROWS,
  UNRELATED_ROWS,
  BEFORE_SNAPSHOT,
  makeRow,
  digestFixture,
} from "./cleanup-fixtures.ts";

const readBefore: SnapshotSource = () => [...BEFORE_SNAPSHOT];
const readAfter: SnapshotSource = async () => [...UNRELATED_ROWS];
const input: OwnershipCleanupInput = { target: TARGET, before: readBefore, after: readAfter };

async function verify(mutate: boolean) {
  const verifyRunner = createAdapterRunner([createOwnershipCleanupAdapter(digestFixture(mutate))]);
  const io = { out: vi.fn<(text: string) => void>(), err: vi.fn<(text: string) => void>() };
  const code = await runCli(["verify", "--json"], io, { verifyRunner });
  expect(io.err).not.toHaveBeenCalled();
  const report: unknown = JSON.parse(String(io.out.mock.calls[0]?.[0]));
  return { code, report };
}

describe("ownership cleanup verification adapter", () => {
  it("passes when only owned smoke run rows are removed and unrelated records remain intact", async () => {
    const evaluation: OwnershipCleanupEvaluation = await verifyOwnershipCleanup(input);
    const expectedCounts: OwnershipCleanupCounts = {
      beforeTotal: 8,
      afterTotal: 6,
      ownedBefore: 2,
      ownedRemoved: 2,
      ownedRemaining: 0,
      unrelatedBefore: 6,
      unrelatedRetained: 6,
      unrelatedDeleted: 0,
      unrelatedMutated: 0,
      unexpectedAfter: 0,
      duplicate: 0,
      malformed: 0,
    };

    expect(evaluation.passed).toBe(true);
    expect(evaluation.checkedCount).toBe(8);
    expect(evaluation.violationCount).toBe(0);
    expect(evaluation.counts).toEqual(expectedCounts);
    expect(evaluation.issues).toEqual([]);
    expect(evaluation.result).toEqual({
      id: OWNERSHIP_CLEANUP_CHECK_ID,
      status: "passed",
      checkedCount: 8,
    });
  });

  it("integrates with executeVerify in JSON mode without mutating injected snapshots", async () => {
    const beforeCopy = [...BEFORE_SNAPSHOT];
    const afterCopy = [...UNRELATED_ROWS];
    const adapter = createOwnershipCleanupAdapter({
      target: TARGET,
      before: beforeCopy,
      after: afterCopy,
    });

    const run = await executeVerify(createAdapterRunner([adapter]), "json");

    expect(run.exitCode).toBe(0);
    expect(run.report.verdict).toBe("passed");
    expect(run.report.checks).toEqual([
      {
        id: OWNERSHIP_CLEANUP_CHECK_ID,
        required: true,
        status: "passed",
        reasonCode: null,
        checkedCount: 8,
        violationCount: 0,
      },
    ]);
    expect(beforeCopy).toEqual(BEFORE_SNAPSHOT);
    expect(afterCopy).toEqual(UNRELATED_ROWS);
  });

  it("fails on broken fixture when owned smoke row remains after cleanup", async () => {
    const evaluation = await verifyOwnershipCleanup({
      target: TARGET,
      before: BEFORE_SNAPSHOT,
      after: [OWNED_ROWS[0]!, ...UNRELATED_ROWS],
    });

    expect(evaluation.passed).toBe(false);
    expect(evaluation.counts.ownedRemoved).toBe(1);
    expect(evaluation.counts.ownedRemaining).toBe(1);
    expect(evaluation.issues).toEqual(["owned_row_not_removed"]);
    expect(evaluation.result).toEqual({
      id: OWNERSHIP_CLEANUP_CHECK_ID,
      status: "failed",
      reasonCode: "ownership_violation",
      checkedCount: 8,
      violationCount: 1,
    });
  });

  it("fails on broken fixture when live, UAT, other tenant, or other run rows are deleted or mutated", async () => {
    const mutatedOtherRun: InventoryRow = { ...UNRELATED_ROWS[3]!, digest: "sha256-tampered" };
    const unexpectedRow = makeRow("notes", "note-new-ghost", { kind: "live" });

    const evaluation = await verifyOwnershipCleanup({
      target: TARGET,
      before: BEFORE_SNAPSHOT,
      after: [mutatedOtherRun, UNRELATED_ROWS[4]!, UNRELATED_ROWS[5]!, unexpectedRow],
    });
    const expectedIssues: readonly OwnershipCleanupIssueCode[] = [
      "unrelated_row_deleted",
      "unrelated_row_deleted",
      "unrelated_row_deleted",
      "unrelated_row_mutated",
      "unexpected_after_row",
    ];

    expect(evaluation.passed).toBe(false);
    expect(evaluation.issues).toEqual(expectedIssues);
    expect(evaluation.counts.unrelatedDeleted).toBe(3);
    expect(evaluation.counts.unrelatedMutated).toBe(1);
    expect(evaluation.counts.unrelatedRetained).toBe(2);
    expect(evaluation.counts.unexpectedAfter).toBe(1);
    expect(evaluation.violationCount).toBe(5);
  });

  it("fails closed on missing, empty, or one-sided evidence", async () => {
    const cases: readonly [unknown, unknown, readonly OwnershipCleanupIssueCode[]][] = [
      [undefined, null, ["missing_snapshot", "missing_snapshot"]],
      [[], [], ["empty_snapshot", "empty_snapshot"]],
      [UNRELATED_ROWS, UNRELATED_ROWS, ["no_owned_rows"]],
      [OWNED_ROWS, [], ["empty_snapshot", "no_unrelated_rows"]],
    ];
    const results = await Promise.all(
      cases.map(([before, after]) => verifyOwnershipCleanup({ target: TARGET, before, after })),
    );
    expect(results.map((r) => r.issues)).toEqual(cases.map(([, , issues]) => issues));
  });

  it("fails closed on invalid target, malformed rows, and duplicate rows", async () => {
    const liveTarget = await verifyOwnershipCleanup({
      target: { application: "notes", tenant: "t", kind: "live", workspaceId: "w", runId: "r" },
      before: BEFORE_SNAPSHOT,
      after: UNRELATED_ROWS,
    });
    expect(liveTarget.issues).toEqual(["invalid_target"]);

    const badLiveRow = {
      table: "notes",
      rowId: "bad-live",
      application: "notes",
      tenant: "t",
      scope: { kind: "live", workspaceId: "nope" },
    };
    const duplicateAndMalformed = await verifyOwnershipCleanup({
      target: TARGET,
      before: [...BEFORE_SNAPSHOT, OWNED_ROWS[0]!, badLiveRow],
      after: [...UNRELATED_ROWS, UNRELATED_ROWS[0]!, { table: "", rowId: "bad" }],
    });

    expect(duplicateAndMalformed.passed).toBe(false);
    expect(duplicateAndMalformed.counts.duplicate).toBe(2);
    expect(duplicateAndMalformed.counts.malformed).toBe(2);
    expect(duplicateAndMalformed.issues).toEqual([
      "duplicate_row",
      "malformed_row",
      "duplicate_row",
      "malformed_row",
    ]);
  });

  it("handles reader errors and throwing row getters without leaking tenant or secret details", async () => {
    const secretToken = "SECRET_DB_TOKEN_DO_NOT_LEAK_4422";
    const failingAdapter = createOwnershipCleanupAdapter({
      target: TARGET,
      before: () => Promise.reject(new Error(`snapshot query failed: ${secretToken}`)),
      after: UNRELATED_ROWS,
    });

    const errorRun = await executeVerify(createAdapterRunner([failingAdapter]), "json");
    expect(errorRun.exitCode).toBe(1);
    expect(errorRun.report.checks[0]?.reasonCode).toBe("check_execution_error");
    expect(errorRun.output).not.toContain(secretToken);
    expect(errorRun.output).not.toContain("tenant-alpha-secret");
    expect(errorRun.output).not.toContain("note-live-1");

    const throwingRow: Record<string, unknown> = {};
    Object.defineProperty(throwingRow, "scope", {
      get() {
        throw new Error(secretToken);
      },
    });
    const malformedAdapter = createOwnershipCleanupAdapter({
      target: TARGET,
      before: [...BEFORE_SNAPSHOT, throwingRow],
      after: UNRELATED_ROWS,
    });

    const malformedRun = await executeVerify(createAdapterRunner([malformedAdapter]), "human");
    expect(malformedRun.exitCode).toBe(1);
    expect(malformedRun.report.checks[0]?.reasonCode).toBe("ownership_violation");
    expect(malformedRun.report.checks[0]?.violationCount).toBe(1);
    expect(malformedRun.output).not.toContain(secretToken);
    expect(malformedRun.output).not.toContain("tenant-alpha-secret");
    expect(malformedRun.output).not.toContain("note-live-1");
  });

  it("rejects live rows without digest evidence", async () => {
    const before = [...OWNED_ROWS, { ...UNRELATED_ROWS[0], digest: undefined }];
    const result = await verifyOwnershipCleanup({ ...input, before });
    expect(result.issues).toContain("malformed_row");
  });

  it("exits 1 when the after reader changes only a shared live digest in place", async () => {
    expect(await verify(false)).toMatchObject({ code: 0, report: { verdict: "passed" } });
    expect(await verify(true)).toMatchObject({
      code: 1,
      report: {
        verdict: "failed",
        checks: [
          {
            id: OWNERSHIP_CLEANUP_CHECK_ID,
            status: "failed",
            reasonCode: "ownership_violation",
            violationCount: 1,
          },
        ],
      },
    });
    const evaluation = await verifyOwnershipCleanup(digestFixture(true));
    expect(evaluation.issues).toEqual(["unrelated_row_mutated"]);
    expect(evaluation.counts.unrelatedMutated).toBe(1);
  });

  it("awaits and captures before state before invoking after even when shared rows mutate", async () => {
    const events: string[] = [];
    const liveRow = { ...makeRow("notes", "note-live-shared", { kind: "live" }, { digest: "v1" }) };
    const uatScope = { kind: "uat" as const, workspaceId: "ws-uat-shared" };
    const uatRow = makeRow("notes", "note-uat-shared", uatScope, { digest: "u1" });
    const evaluation = await verifyOwnershipCleanup({
      target: TARGET,
      before: async () => {
        events.push("before:start");
        await Promise.resolve();
        events.push("before:end");
        return [OWNED_ROWS[0]!, liveRow, uatRow];
      },
      after: async () => {
        events.push("after:start");
        liveRow.digest = "v2-mutated";
        uatScope.workspaceId = "ws-uat-mutated";
        return [liveRow, uatRow];
      },
    });
    expect(events).toEqual(["before:start", "before:end", "after:start"]);
    expect(evaluation.passed).toBe(false);
    expect(evaluation.counts.unrelatedMutated).toBe(2);
    expect(evaluation.issues).toEqual(["unrelated_row_mutated", "unrelated_row_mutated"]);
  });

  it("skips reader callbacks on invalid target and unsafe before snapshots", async () => {
    const beforeSpy = vi.fn<() => readonly InventoryRow[]>(() => BEFORE_SNAPSHOT);
    const afterSpy = vi.fn<() => readonly InventoryRow[]>(() => UNRELATED_ROWS);
    const invalidTarget = await verifyOwnershipCleanup({
      target: { ...TARGET, kind: "live" },
      before: beforeSpy,
      after: afterSpy,
    });
    expect(invalidTarget.issues).toEqual(["invalid_target"]);
    expect(beforeSpy).not.toHaveBeenCalled();
    const unsafeBeforeCases: readonly [unknown, readonly OwnershipCleanupIssueCode[]][] = [
      [undefined, ["missing_snapshot"]],
      [() => Promise.reject(new Error("boom")), ["snapshot_reader_error"]],
      [() => "not-an-array", ["malformed_snapshot"]],
      [() => [], ["empty_snapshot"]],
      [
        [...BEFORE_SNAPSHOT, null, OWNED_ROWS[0]],
        ["malformed_row", "duplicate_row"],
      ],
      [() => UNRELATED_ROWS, ["no_owned_rows"]],
      [() => OWNED_ROWS, ["no_unrelated_rows"]],
    ];
    const results = await Promise.all(
      unsafeBeforeCases.map(([before]) =>
        verifyOwnershipCleanup({ target: TARGET, before, after: afterSpy }),
      ),
    );
    expect(results.map((r) => [r.passed, r.issues])).toEqual(
      unsafeBeforeCases.map(([, issues]) => [false, issues]),
    );
    expect(afterSpy).not.toHaveBeenCalled();
  });
});
