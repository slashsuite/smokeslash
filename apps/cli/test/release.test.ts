import { compareBaselineReports } from "../src/verify/baseline.ts";
import { expect, test } from "vitest";
import { executeReleaseVerify, executeVerify } from "../src/verify/command.ts";
import { CHECK_IDS, createAdapterRunner } from "../src/verify/runner.ts";
import type { VerifyCheckAdapter } from "../src/verify/runner.ts";

function adapters(passes = 6): VerifyCheckAdapter[] {
  return CHECK_IDS.map((id, i) => ({
    check: { id, required: true },
    run: () =>
      i < passes
        ? { id, status: "passed", checkedCount: 1 }
        : { id, status: "exempted", reasonCode: "not_applicable_to_target" },
  }));
}

test("one registration cannot pass release", async () => {
  const runner = createAdapterRunner(adapters().slice(0, 1));
  expect((await executeVerify(runner)).exitCode).toBe(0);
  const result = await executeReleaseVerify(runner);
  expect(result.exitCode).toBe(1);
  expect(result.report.counts.missing).toBe(5);
  expect(result.output).toContain("INCOMPLETE (exit 1)");
});

test("one pass with five exemptions cannot pass release", async () => {
  const runner = createAdapterRunner(adapters(1));
  expect((await executeVerify(runner)).exitCode).toBe(0);
  const result = await executeReleaseVerify(runner);
  expect(result.exitCode).toBe(1);
  expect(result.report.counts.incompleteRequired).toBe(5);
});

test("six passes or only specifically allowed exemptions pass", async () => {
  expect((await executeReleaseVerify(createAdapterRunner(adapters()))).exitCode).toBe(0);
  const runner = createAdapterRunner(adapters(5));
  const result = await executeReleaseVerify(runner, {
    format: "json",
    allowExemptions: [CHECK_IDS[5]],
  });
  expect(JSON.parse(result.output)).toEqual(result.report);
  expect(result.report).toMatchObject({
    exitCode: 0,
    verdict: "passed",
    counts: { passed: 5, exempted: 1, incompleteRequired: 0 },
  });
  expect((await executeReleaseVerify(runner, { allowExemptions: [CHECK_IDS[0]] })).exitCode).toBe(
    1,
  );
  expect(
    (await executeReleaseVerify(createAdapterRunner(adapters(0)), { allowExemptions: CHECK_IDS }))
      .exitCode,
  ).toBe(1);
});

test("callbacks cannot weaken policy or supply an omitted registration", async () => {
  expect(Object.isFrozen(CHECK_IDS)).toBe(true);
  const registeredChecks = CHECK_IDS.map((id) => ({ id, required: false }));
  const allowExemptions: (typeof CHECK_IDS)[number][] = [];
  const runner = createAdapterRunner(adapters(5));
  const result = await executeReleaseVerify(
    {
      registeredChecks,
      run() {
        registeredChecks.pop();
        allowExemptions.push(CHECK_IDS[5]);
        return runner.run();
      },
    },
    { allowExemptions, format: "json" },
  );
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(result.output)).toMatchObject({
    verdict: "incomplete",
    counts: { required: 6, incompleteRequired: 1, exempted: 1 },
  });
  const omitted = await executeReleaseVerify(
    { registeredChecks, run: () => runner.run() },
    { allowExemptions },
  );
  expect(omitted.report.counts).toMatchObject({ missing: 1, unregistered: 1 });
  expect(omitted.exitCode).toBe(1);
  const missing = await executeReleaseVerify(
    {
      registeredChecks: runner.registeredChecks.map(({ id }) => ({ id, required: false })),
      run: async () => (await runner.run()).slice(0, 5),
    },
    { allowExemptions },
  );
  expect(missing.exitCode).toBe(1);
  expect(missing.report.counts.incompleteRequired).toBe(1);
});

test("bad registrations, results and policies fail safely", async () => {
  const runner = createAdapterRunner(adapters());
  const results = await runner.run();
  const unknown = "private-value";
  const attempts = [];
  for (const id of [CHECK_IDS[0], unknown]) {
    const registeredChecks = [...runner.registeredChecks, { id, required: true }];
    const run = () => [...results, { id, status: "passed" as const, checkedCount: 1 }];
    for (const invalid of [
      { ...runner, registeredChecks },
      { ...runner, run },
    ]) {
      attempts.push(executeReleaseVerify(invalid));
    }
  }
  for (const policy of [null, "bad", [unknown], [CHECK_IDS[0], CHECK_IDS[0]]]) {
    const options = Object.defineProperty({}, "allowExemptions", { value: policy });
    attempts.push(executeReleaseVerify(runner, options));
  }
  for (const result of await Promise.all(attempts)) {
    expect(result.report.counts.required).toBe(6);
    expect(
      compareBaselineReports({ prior: result.report, current: result.report }).issues,
    ).not.toContain("malformed_prior_report");
    expect(result.exitCode).toBe(1);
    expect(result.output).not.toContain(unknown);
  }
  const failed = await executeReleaseVerify({
    ...runner,
    run() {
      throw Error(unknown);
    },
  });
  expect(failed.exitCode).toBe(1);
  expect(failed.output).not.toContain(unknown);
});

test("allow lists never excuse failed or incomplete results", async () => {
  const runner = createAdapterRunner(adapters());
  const rest = (await runner.run()).slice(1);
  const id = CHECK_IDS[0];
  const invalid = [
    { id, status: "failed", reasonCode: "isolation_violation" },
    { id, status: "unconfigured", reasonCode: "adapter_not_configured" },
    { id, status: "unsupported", reasonCode: "runtime_unsupported" },
  ] as const;
  await Promise.all(
    invalid.map(async (result) => {
      expect(
        (
          await executeReleaseVerify(
            { ...runner, run: () => [result, ...rest] },
            { allowExemptions: CHECK_IDS },
          )
        ).exitCode,
      ).toBe(1);
    }),
  );
});

test("baseline validation recognizes a partially allowed release report", async () => {
  const prior = await executeReleaseVerify(createAdapterRunner(adapters(4)), {
    allowExemptions: [CHECK_IDS[4]],
  });
  const current = await executeReleaseVerify(createAdapterRunner(adapters()));
  const comparison = compareBaselineReports({ prior: prior.report, current: current.report });
  expect(comparison.issues).toContain("incomplete_prior_report");
  expect(comparison.issues).not.toContain("malformed_prior_report");
});

test("inherited exemptions cannot authorize a release", async () => {
  const options = {};
  Object.setPrototypeOf(options, { allowExemptions: [CHECK_IDS[5]] });
  expect((await executeReleaseVerify(createAdapterRunner(adapters(5)), options)).exitCode).toBe(1);
});

test.each([0, 1])("a throwing runner fails only its %i registered checks", async (count) => {
  const result = await executeReleaseVerify({
    registeredChecks: CHECK_IDS.slice(0, count).map((id) => ({ id, required: false })),
    run() {
      throw Error("private");
    },
  });
  expect(result.exitCode).toBe(1);
  expect(result.report.counts).toMatchObject({ failed: count, missing: 6 - count, required: 6 });
  expect(result.output).not.toContain("private");
});

test("sparse allow lists cannot inherit exemption IDs", async () => {
  const allowExemptions: (typeof CHECK_IDS)[number][] = [];
  allowExemptions.length = 1;
  Object.setPrototypeOf(allowExemptions, [CHECK_IDS[5]]);
  const result = await executeReleaseVerify(createAdapterRunner(adapters(5)), { allowExemptions });
  expect(result.exitCode).toBe(1);
});

test("release ignores inherited registrations and results", async () => {
  const runner = createAdapterRunner(adapters());
  const results = await runner.run();
  expect((await executeReleaseVerify(createAdapterRunner(sparse(adapters())))).exitCode).toBe(1);
  const missing = await executeReleaseVerify({ ...runner, run: () => sparse(results) });
  expect(missing.exitCode).toBe(1);
  expect(missing.report.counts.missing).toBe(1);
  const absent = await executeReleaseVerify({
    ...runner,
    registeredChecks: sparse(runner.registeredChecks),
  });
  expect(absent.exitCode).toBe(1);
});

test("release rejects non-record policy containers", async () => {
  const options = {};
  Object.setPrototypeOf(options, Set.prototype);
  expect((await executeReleaseVerify(createAdapterRunner(adapters()), options)).exitCode).toBe(1);
});

const sparse = <T>(items: readonly T[]) => {
  const copy = items.slice();
  Reflect.deleteProperty(copy, "0");
  Object.setPrototypeOf(copy, items);
  return copy;
};

test("hidden violations still invalidate a pass", async () => {
  const runner = createAdapterRunner(adapters());
  const results = await runner.run();
  Object.defineProperty(results[0], "violationCount", { value: 1 });
  expect((await executeReleaseVerify({ ...runner, run: () => results })).exitCode).toBe(1);
});

test("release validation sees violations exposed by a class getter", async () => {
  class Evidence {
    get violationCount() {
      return 1;
    }
  }
  const runner = createAdapterRunner(adapters());
  const results = (await runner.run()).map((entry) => Object.assign(new Evidence(), entry));
  expect((await executeReleaseVerify({ ...runner, run: () => results })).exitCode).toBe(1);
});

test("unknown options preserve the requested JSON failure format", async () => {
  const options = { format: "json", allowExemption: [] } as const;
  const result = await executeReleaseVerify(createAdapterRunner(adapters()), options);
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(result.output)).toEqual(result.report);
});
