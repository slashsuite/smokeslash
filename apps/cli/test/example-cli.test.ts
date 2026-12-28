import { describe, expect, it } from "vitest";
import { run, type CliOptions } from "../src/cli.ts";
import { BASELINE_COMPARISON_CHECK_ID } from "../src/verify/baseline.ts";
import {
  createExampleVerifyRunner,
  EXAMPLE_CHECK_IDS,
  type ExampleCheckId,
} from "../src/verify/example.ts";
import { createAdapterRunner } from "../src/verify/runner.ts";
import type { VerifyReport } from "../src/verify/types.ts";

interface ExampleJsonReport extends VerifyReport {
  readonly mode?: string;
  readonly synthetic?: boolean;
  readonly brokenCheckId?: string | null;
}

async function capture(argv: string[], options?: CliOptions) {
  let out = "";
  let err = "";
  const code = await run(argv, { out: (t) => (out += t), err: (t) => (err += t) }, options);
  return { code, out, err };
}

function isExampleJsonReport(value: unknown): value is ExampleJsonReport {
  return (
    typeof value === "object" &&
    value !== null &&
    "schemaVersion" in value &&
    "verdict" in value &&
    "counts" in value &&
    "checks" in value
  );
}

function parseJsonReport(output: string): ExampleJsonReport {
  const parsed: unknown = JSON.parse(output);
  if (!isExampleJsonReport(parsed)) {
    throw new Error("Expected JSON verify report");
  }
  return parsed;
}

describe("smokeslash verify --example", () => {
  it("passes all six checks in human format and clearly marks synthetic example mode", async () => {
    const result = await capture(["verify", "--example"]);
    expect(result.code).toBe(0);
    expect(result.err).toBe("");
    expect(result.out).toContain("smokeslash verify [synthetic example]: PASSED (exit 0)");
    expect(result.out).toContain("mode: synthetic-example (in-memory fixtures; not production)");
    expect(result.out).toContain("registered=6 required=6 passed=6 failed=0");
    for (const id of EXAMPLE_CHECK_IDS) {
      expect(result.out).toContain(`- ${id} [required] passed`);
    }
    expect(result.out).toContain("only registered checks were evaluated");
  });

  it("passes all six checks in json format with synthetic metadata and non-zero checked counts", async () => {
    const result = await capture(["verify", "--example", "--json"]);
    expect(result.code).toBe(0);
    expect(result.err).toBe("");

    const report = parseJsonReport(result.out);
    expect(report).toMatchObject({
      schemaVersion: 1,
      mode: "synthetic-example",
      synthetic: true,
      brokenCheckId: null,
      verdict: "passed",
      exitCode: 0,
      counts: {
        registered: 6,
        required: 6,
        passed: 6,
        failed: 0,
        exempted: 0,
        unconfigured: 0,
        unsupported: 0,
        missing: 0,
        incompleteRequired: 0,
        unregistered: 0,
        duplicate: 0,
      },
      scope: {
        registeredChecksOnly: true,
        impliesArbitraryNetworkIsolation: false,
        impliesDownstreamDataIsolation: false,
      },
    });
    expect(report.checks).toHaveLength(6);
    for (const check of report.checks) {
      expect(check.status).toBe("passed");
    }
    expect(Object.fromEntries(report.checks.map((c) => [c.id, c.checkedCount]))).toEqual({
      "declared-tables-and-grants": 4,
      "role-scoped-reads-and-writes": 15,
      "queue-propagation": 3,
      "fake-receipt-inspection": 2,
      "ownership-cleanup": 6,
      "baseline-report-comparison": 5,
    });
  });

  it("supports repeat runs on the same example runner with consistent healthy counts", async () => {
    const runner = createExampleVerifyRunner();
    const first = await capture(["verify", "--json"], { verifyRunner: runner });
    const second = await capture(["verify", "--json"], { verifyRunner: runner });

    expect(first.code).toBe(0);
    expect(second.code).toBe(0);
    expect(first.err).toBe("");
    expect(second.err).toBe("");

    expect(second.out).toBe(first.out);
    const firstReport = parseJsonReport(first.out);
    const secondReport = parseJsonReport(second.out);
    expect(firstReport.verdict).toBe("passed");
    expect(secondReport.verdict).toBe("passed");
    expect(Object.fromEntries(secondReport.checks.map((c) => [c.id, c.checkedCount]))).toEqual({
      "declared-tables-and-grants": 4,
      "role-scoped-reads-and-writes": 15,
      "queue-propagation": 3,
      "fake-receipt-inspection": 2,
      "ownership-cleanup": 6,
      "baseline-report-comparison": 5,
    });
  });

  it("accepts --json before --example", async () => {
    const result = await capture(["verify", "--json", "--example"]);
    expect(result.code).toBe(0);
    expect(result.err).toBe("");
    const report = parseJsonReport(result.out);
    expect(report.verdict).toBe("passed");
    expect(report.synthetic).toBe(true);
  });

  it("supports deliberate baseline mismatch via --broken baseline-report-comparison", async () => {
    const human = await capture(["verify", "--example", "--broken", BASELINE_COMPARISON_CHECK_ID]);
    expect(human.code).toBe(1);
    expect(human.err).toBe("");
    expect(human.out).toContain("smokeslash verify [synthetic example]: FAILED (exit 1)");
    expect(human.out).toContain(`broken=${BASELINE_COMPARISON_CHECK_ID}`);
    expect(human.out).toContain(
      `${BASELINE_COMPARISON_CHECK_ID} [required] failed (reason=baseline_mismatch`,
    );

    const json = await capture([
      "verify",
      "--example",
      "--broken",
      BASELINE_COMPARISON_CHECK_ID,
      "--json",
    ]);
    expect(json.code).toBe(1);
    expect(json.err).toBe("");
    const report = parseJsonReport(json.out);
    expect(report.verdict).toBe("failed");
    expect(report.exitCode).toBe(1);
    expect(report.synthetic).toBe(true);
    expect(report.mode).toBe("synthetic-example");
    expect(report.brokenCheckId).toBe(BASELINE_COMPARISON_CHECK_ID);
    expect(report.counts.passed).toBe(5);
    expect(report.counts.failed).toBe(1);

    const baseline = report.checks.find((c) => c.id === BASELINE_COMPARISON_CHECK_ID);
    expect(baseline).toMatchObject({
      id: BASELINE_COMPARISON_CHECK_ID,
      required: true,
      status: "failed",
      reasonCode: "baseline_mismatch",
      checkedCount: 6,
      violationCount: 1,
    });
  });

  it.each(
    EXAMPLE_CHECK_IDS.filter(
      (id): id is Exclude<ExampleCheckId, typeof BASELINE_COMPARISON_CHECK_ID> =>
        id !== BASELINE_COMPARISON_CHECK_ID,
    ),
  )("fails with exit 1 when --broken %s is selected", async (brokenId) => {
    const result = await capture(["verify", "--example", `--broken=${brokenId}`, "--json"]);
    expect(result.code).toBe(1);
    expect(result.err).toBe("");

    const report = parseJsonReport(result.out);
    expect(report.verdict).toBe("failed");
    expect(report.exitCode).toBe(1);
    expect(report.mode).toBe("synthetic-example");
    expect(report.synthetic).toBe(true);
    expect(report.brokenCheckId).toBe(brokenId);

    const brokenEntry = report.checks.find((c) => c.id === brokenId);
    expect(brokenEntry?.status).toBe("failed");
    expect(report.checks.filter((c) => c.status === "failed")).toHaveLength(2);
    expect(brokenEntry?.violationCount).toBeGreaterThan(0);
    expect(brokenEntry?.reasonCode).toBe(
      {
        "declared-tables-and-grants": "grant_violation",
        "role-scoped-reads-and-writes": "isolation_violation",
        "queue-propagation": "queue_propagation_failure",
        "fake-receipt-inspection": "receipt_mismatch",
        "ownership-cleanup": "ownership_violation",
      }[brokenId],
    );

    const baselineEntry = report.checks.find((c) => c.id === BASELINE_COMPARISON_CHECK_ID);
    expect(baselineEntry?.status).toBe("failed");
    expect(baselineEntry?.reasonCode).toBe("baseline_mismatch");
  });

  it("exits 2 on unknown --broken check id without echoing arbitrary input", async () => {
    const secretLike = "postgres://admin:super-secret@db.internal/prod";
    const result = await capture(["verify", "--example", "--broken", secretLike]);
    expect(result.code).toBe(2);
    expect(result.out).toBe("");
    expect(result.err).toContain("unknown check id for --broken");
    expect(result.err).toContain("smokeslash verify --example");
    expect(result.err).not.toContain("super-secret");
  });

  it.each([
    [["verify", "--broken", "queue-propagation"]],
    [["verify", "--broken", "queue-propagation", "--json"]],
    [["verify", "--example", "--broken"]],
    [["verify", "--example", "--broken="]],
    [["verify", "--example", "--broken", "--json"]],
    [["verify", "--example", "--example"]],
    [["verify", "--example", "--json", "--json"]],
    [["verify", "--example", "--broken", "queue-propagation", "--broken", "ownership-cleanup"]],
    [["verify", "--example", "--unknown"]],
    [["verify", "--example", "extra"]],
    [["verify", "--help", "--example"]],
  ])("exits 2 on malformed arguments %j", async (argv) => {
    const result = await capture(argv);
    expect(result.code).toBe(2);
    expect(result.out).toBe("");
    expect(result.err).toContain("usage:");
  });

  it("keeps default and injected verify output distinct from synthetic example output", async () => {
    const defaultHuman = await capture(["verify"]);
    expect(defaultHuman.code).toBe(1);
    expect(defaultHuman.out).not.toContain("synthetic");
    expect(defaultHuman.out).toContain("smokeslash verify: INCOMPLETE (exit 1)");

    const defaultJson = await capture(["verify", "--json"]);
    expect(defaultJson.code).toBe(1);
    const parsedDefault = parseJsonReport(defaultJson.out);
    expect(parsedDefault.synthetic).toBeUndefined();
    expect(parsedDefault.mode).toBeUndefined();

    const runner = createAdapterRunner([
      {
        check: { id: "declared-tables-and-grants", required: true },
        run: () => ({ id: "declared-tables-and-grants", status: "passed", checkedCount: 2 }),
      },
    ]);
    const injected = await capture(["verify", "--json"], { verifyRunner: runner });
    expect(injected.code).toBe(0);
    const parsedInjected = parseJsonReport(injected.out);
    expect(parsedInjected.verdict).toBe("passed");
    expect(parsedInjected.synthetic).toBeUndefined();
    expect(parsedInjected.mode).toBeUndefined();
  });

  it("documents --example and --broken in help output", async () => {
    const topHelp = await capture(["--help"]);
    expect(topHelp.code).toBe(0);
    expect(topHelp.out).toContain("smokeslash verify --example [--broken <check-id>] [--json]");

    const verifyHelp = await capture(["verify", "--help"]);
    expect(verifyHelp.code).toBe(0);
    expect(verifyHelp.out).toContain("smokeslash verify --example [--broken <check-id>] [--json]");
    for (const id of EXAMPLE_CHECK_IDS) {
      expect(verifyHelp.out).toContain(id);
    }
  });
});
