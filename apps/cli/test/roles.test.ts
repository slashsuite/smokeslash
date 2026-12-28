import { APP, TENANT, makeCase, type CaseTuple } from "./role-fixtures.ts";
import { describe, expect, it } from "vitest";
import { executeVerify } from "../src/verify/command.ts";
import {
  ROLE_SCOPED_READS_AND_WRITES_CHECK_ID,
  createRoleScopedReadsAndWritesAdapter,
  verifyRoleScopedReadsAndWrites,
  type RoleScopedCheckInput,
  type RoleScopedProbeCase,
  type RoleProbeRequest,
  type RoleScopedProbeOutcome,
  type RoleWorkspaceScope as Scope,
  type RoleScopedProbe,
} from "../src/verify/roles.ts";
import { createAdapterRunner } from "../src/verify/runner.ts";

const OTHER_TENANT = "tenant-secret-beta";
const LIVE = { kind: "live" } as const;
const UAT = { kind: "uat", workspaceId: "uat-shared-01" } as const;
const SMOKE = { kind: "smoke", workspaceId: "smoke-auto-01", runId: "run-001" } as const;
const OTHER_RUN = { kind: "smoke", workspaceId: "smoke-auto-01", runId: "run-002" } as const;
const WORKSPACES = { live: LIVE, uat: UAT, smoke: SMOKE };

const PASSING_CASES: readonly RoleScopedProbeCase[] = (
  [
    ["live-reader-read", "reader", LIVE, LIVE, "read", "allow"],
    ["live-writer-write-denied", "writer", LIVE, LIVE, "write", "deny"],
    ["live-outsider-read-denied", "none", LIVE, LIVE, "read", "deny"],
    ["uat-reader-read", "reader", UAT, UAT, "read", "allow"],
    ["uat-writer-write", "writer", UAT, UAT, "write", "allow"],
    ["uat-reader-write-denied", "reader", UAT, UAT, "write", "deny"],
    ["smoke-reader-read", "reader", SMOKE, SMOKE, "read", "allow"],
    ["smoke-writer-write", "writer", SMOKE, SMOKE, "write", "allow"],
    ["smoke-reader-write-denied", "reader", SMOKE, SMOKE, "write", "deny"],
    ["smoke-live-read", "reader", SMOKE, LIVE, "read", "deny"],
    ["smoke-uat-read", "reader", SMOKE, UAT, "read", "deny"],
    ["smoke-uat-write", "writer", SMOKE, UAT, "write", "deny"],
    ["smoke-to-live-write-denied", "writer", SMOKE, LIVE, "write", "deny"],
    ["cross-tenant-uat-read-denied", "reader", UAT, UAT, "read", "deny", OTHER_TENANT],
    ["cross-run-smoke-write-denied", "writer", OTHER_RUN, SMOKE, "write", "deny"],
  ] as const satisfies readonly CaseTuple[]
).map(makeCase);

function sameScope(a: Scope, b: Scope): boolean {
  if (a.kind === "live") return b.kind === "live";
  if (a.kind === "uat") return b.kind === "uat" && a.workspaceId === b.workspaceId;
  return b.kind === "smoke" && a.workspaceId === b.workspaceId && a.runId === b.runId;
}

const omitMutated = ({ mutated: _m, ...r }: RoleScopedProbeOutcome): RoleScopedProbeOutcome => r;
const noMut = (o: RoleScopedProbeOutcome): RoleScopedProbeOutcome => ({ ...o, mutated: false });
const allowNoMut = (o: RoleScopedProbeOutcome): RoleScopedProbeOutcome =>
  noMut({ ...o, decision: "allowed" });

function strictProbe(req: RoleProbeRequest): RoleScopedProbeOutcome {
  const same = req.actorTenant === req.targetTenant && sameScope(req.actorScope, req.targetScope);
  const canRead = same && (req.role === "reader" || req.role === "writer");
  const canWrite = same && req.targetScope.kind !== "live" && req.role === "writer";
  const allowed = req.operation === "read" ? canRead : canWrite;
  return {
    caseId: req.id,
    operation: req.operation,
    decision: allowed ? "allowed" : "denied",
    targetTenant: req.targetTenant,
    targetScope: req.targetScope,
    mutated: allowed && req.operation === "write",
  };
}

const LEAKY_IDS = new Set([
  "cross-tenant-uat-read-denied",
  "cross-run-smoke-write-denied",
  "live-writer-write-denied",
]);

const leakyProbe: RoleScopedProbe = (req) => {
  const out = strictProbe(req);
  return LEAKY_IDS.has(req.id)
    ? { ...out, decision: "allowed", mutated: req.operation === "write" }
    : out;
};

function brokenResultProbe(req: RoleProbeRequest): unknown {
  const out = strictProbe(req);
  if (req.id === "live-reader-read") return undefined;
  if (req.id === "uat-reader-read") return { caseId: req.id, decision: "allowed" };
  if (req.id === "uat-writer-write") return { ...out, caseId: "wrong-case-id" };
  if (req.id === "smoke-reader-write-denied") return { ...out, mutated: true };
  return out;
}

const baseInput = (overrides: Partial<RoleScopedCheckInput> = {}): RoleScopedCheckInput => ({
  application: APP,
  tenant: TENANT,
  workspaces: WORKSPACES,
  cases: PASSING_CASES,
  probe: strictProbe,
  ...overrides,
});

const runCheck = (overrides: Partial<RoleScopedCheckInput> = {}) =>
  verifyRoleScopedReadsAndWrites(baseInput(overrides));

const patchProbe =
  (id: string, fn: (o: RoleScopedProbeOutcome) => RoleScopedProbeOutcome) =>
  (req: RoleProbeRequest): RoleScopedProbeOutcome =>
    req.id === id ? fn(strictProbe(req)) : strictProbe(req);

const mkRunner = (overrides?: Partial<RoleScopedCheckInput>) =>
  createAdapterRunner([createRoleScopedReadsAndWritesAdapter(baseInput(overrides))]);
const mapScopes = (cases: readonly RoleScopedProbeCase[], fn: (s: Scope) => Scope) =>
  cases.map((c) => ({ ...c, actorScope: fn(c.actorScope), targetScope: fn(c.targetScope) }));
const expectFail = (
  res: { passed: boolean; counts: object; issues: readonly string[] },
  counts: object,
  issues: readonly string[],
) => {
  expect(res).toMatchObject({ passed: false, counts });
  for (const issue of issues) expect(res.issues).toContain(issue);
};
const isFrozen = (v: unknown) => Object.isFrozen(v);
const mutateExpected = (req: RoleProbeRequest): RoleScopedProbeOutcome => {
  if (req.id !== "smoke-writer-write") return strictProbe(req);
  Object.assign(req, { expected: "deny" });
  return { ...strictProbe(req), decision: "denied", mutated: false };
};
const mutateTarget = (req: RoleProbeRequest): RoleScopedProbeOutcome => {
  if (req.id !== "smoke-writer-write" || req.targetScope.kind !== "smoke") return strictProbe(req);
  (req.targetScope as { runId: string }).runId = "wrong-run";
  return { ...strictProbe(req), targetScope: req.targetScope };
};

describe("verifyRoleScopedReadsAndWrites", () => {
  it("passes with synthetic role-scoped evidence across live, UAT, smoke, tenant and run boundaries", async () => {
    const res = await runCheck();
    const n = PASSING_CASES.length;
    expect(res).toMatchObject({
      passed: true,
      issues: [],
      checkedCount: n,
      counts: { tenantBoundaryDenied: 1, runBoundaryDenied: 1 },
      result: { id: ROLE_SCOPED_READS_AND_WRITES_CHECK_ID, status: "passed", checkedCount: n },
    });
    const c = res.counts;
    expect(Math.min(c.liveAllowed, c.liveDenied, c.uatAllowed)).toBeGreaterThanOrEqual(1);
    expect(Math.min(c.uatDenied, c.smokeAllowed, c.smokeDenied)).toBeGreaterThanOrEqual(1);
  });

  it("rejects deliberately broken probes that allow cross-tenant reads, cross-run writes, or live writes", async () => {
    const res = await runCheck({ probe: leakyProbe });
    expect(res.result).toMatchObject({ status: "failed", reasonCode: "isolation_violation" });
    expectFail(res, { unexpectedAllows: 2, conflictingResults: 1 }, [
      "unexpected_allow",
      "conflicting_probe_result",
      "missing_tenant_boundary",
      "missing_run_boundary",
    ]);
  });

  it("rejects missing, incomplete, and conflicting probe results", async () => {
    const res = await verifyRoleScopedReadsAndWrites({ ...baseInput(), probe: brokenResultProbe });
    expect(res.passed).toBe(false);
    expectFail(res, { missingResults: 1, incompleteResults: 1, conflictingResults: 2 }, [
      "missing_probe_result",
      "incomplete_probe_result",
      "conflicting_probe_result",
    ]);
  });

  it("rejects incomplete coverage, missing boundaries, unsafe expectations, and conflicting cases", async () => {
    const drop = new Set([
      "cross-tenant-uat-read-denied",
      "cross-run-smoke-write-denied",
      "smoke-writer-write",
      "smoke-reader-read",
    ]);
    const cases = [
      ...PASSING_CASES.filter((c) => !drop.has(c.id)),
      makeCase(["unsafe-live-write", "writer", LIVE, LIVE, "write", "allow"]),
      makeCase(["conflict-live-read", "reader", LIVE, LIVE, "read", "deny"]),
    ];
    const res = await runCheck({ cases });
    expect(res.passed).toBe(false);
    expectFail(res, {}, [
      "incomplete_smoke_coverage",
      "missing_tenant_boundary",
      "missing_run_boundary",
      "unsafe_expectation",
      "conflicting_case",
    ]);
  });

  it("rejects invalid configuration, missing probe, and empty case lists", async () => {
    const invalid = {
      application: APP,
      tenant: "",
      workspaces: { live: LIVE },
      cases: [],
      probe: null,
    };
    expect(await verifyRoleScopedReadsAndWrites(invalid)).toMatchObject({
      passed: false,
      issues: ["invalid_config", "missing_probe", "empty_cases"],
      result: { status: "failed", reasonCode: "isolation_violation" },
    });
  });

  it("integrates with VerifyCheckAdapter and executeVerify without leaking raw diagnostics or identifiers", async () => {
    const okRun = await executeVerify(mkRunner(), "json");
    expect(okRun).toMatchObject({ exitCode: 0, report: { verdict: "passed" } });
    for (const s of [TENANT, OTHER_TENANT, "uat-shared-01", "run-001"]) {
      expect(okRun.output).not.toContain(s);
    }
    const failRunner = mkRunner({
      probe: () => {
        throw new Error("fatal: postgres://admin:top-secret-pw@prod.internal/notes");
      },
    });
    const [failHuman, failJson] = await Promise.all([
      executeVerify(failRunner, "human"),
      executeVerify(failRunner, "json"),
    ]);
    expect(failHuman.exitCode).toBe(1);
    expect(failHuman.report.checks[0]?.reasonCode).toBe("check_execution_error");
    for (const out of [failHuman.output, failJson.output]) {
      expect(out).not.toMatch(/top-secret-pw|tenant-secret-alpha/);
    }
  });

  it("distinguishes colon-delimited smoke scopes with structured equality and passes a valid control", async () => {
    const colonSmoke = { kind: "smoke", workspaceId: "a:b", runId: "c" } as const;
    const aliased = { kind: "smoke", workspaceId: "a", runId: "b:c" } as const;
    const otherRun = { kind: "smoke", workspaceId: "a:b", runId: "c:other" } as const;
    const workspaces = { live: LIVE, uat: UAT, smoke: colonSmoke };
    const cases = mapScopes(PASSING_CASES, (s) => {
      if (sameScope(s, SMOKE)) return colonSmoke;
      return sameScope(s, OTHER_RUN) ? otherRun : s;
    });
    const run = (o: Partial<RoleScopedCheckInput> = {}) => runCheck({ workspaces, cases, ...o });
    const [ok, aliasedProbe, unsafeAlias, wrongCov] = await Promise.all([
      run(),
      run({ probe: patchProbe("smoke-writer-write", (o) => ({ ...o, targetScope: aliased })) }),
      run({
        cases: [
          ...cases,
          makeCase(["alias-allow", "reader", colonSmoke, aliased, "read", "allow"]),
        ],
      }),
      run({ cases: mapScopes(cases, (s) => (sameScope(s, colonSmoke) ? aliased : s)) }),
    ]);
    expect(ok).toMatchObject({ passed: true, issues: [] });
    expectFail(aliasedProbe, { conflictingResults: 1 }, ["conflicting_probe_result"]);
    expectFail(unsafeAlias, {}, ["unsafe_expectation"]);
    expectFail(wrongCov, { smokeAllowed: 0, smokeDenied: 0 }, ["incomplete_smoke_coverage"]);
  });

  it("requires mutation evidence on allowed writes and explicit non-mutation on denied writes", async () => {
    const badWrites = [
      ["uat-writer-write", noMut, "conflictingResults", "conflicting_probe_result"],
      ["smoke-writer-write", omitMutated, "incompleteResults", "incomplete_probe_result"],
      ["live-writer-write-denied", omitMutated, "incompleteResults", "incomplete_probe_result"],
      ["live-writer-write-denied", allowNoMut, "conflictingResults", "conflicting_probe_result"],
    ] as const;
    const [readControl, ...results] = await Promise.all([
      runCheck({
        probe: (req) =>
          req.operation === "read" ? omitMutated(strictProbe(req)) : strictProbe(req),
      }),
      ...badWrites.map(([id, fn]) => runCheck({ probe: patchProbe(id, fn) })),
    ]);
    expect(readControl).toMatchObject({ passed: true, issues: [] });
    for (const [i, [, , key, issue]] of badWrites.entries()) {
      expectFail(results[i]!, { [key]: 1 }, [issue]);
    }
  });

  it.each(["smoke-live-read", "smoke-uat-read", "smoke-uat-write"])(
    "requires %s denial evidence",
    async (id) => {
      const res = await runCheck({ cases: PASSING_CASES.filter((c) => c.id !== id) });
      expect(res.issues).toContain("missing_workspace_boundary");
    },
  );

  it("requires allowed controls for tenant and run denials", async () => {
    const cases = PASSING_CASES.map((c) =>
      c.id.startsWith("cross-") ? { ...c, role: "none" } : c,
    );
    const result = await runCheck({ cases });
    expect(result.issues).toEqual(["missing_tenant_boundary", "missing_run_boundary"]);
  });

  it("isolates probe requests from evaluator evidence without freezing caller input", async () => {
    const callerCases = mapScopes(PASSING_CASES, (s) => ({ ...s }));
    const targetCase = callerCases.find((c) => c.id === "smoke-writer-write")!;
    let sawFrozen = true;
    const [control, expectedRes, targetRes] = await Promise.all([
      runCheck({
        cases: callerCases,
        probe: (req) => {
          expect(req).not.toHaveProperty("expected");
          sawFrozen &&= [req, req.actorScope, req.targetScope].every(isFrozen);
          return strictProbe(req);
        },
      }),
      runCheck({ cases: callerCases, probe: mutateExpected }),
      runCheck({ cases: callerCases, probe: mutateTarget }),
    ]);
    expect(control).toMatchObject({ passed: true, issues: [] });
    expect(sawFrozen).toBe(true);
    expect(expectedRes).toMatchObject({ passed: false, issues: ["probe_execution_error"] });
    expect(targetRes).toMatchObject({ passed: false, issues: ["probe_execution_error"] });
    const callerObjs = [callerCases, targetCase, targetCase.actorScope, targetCase.targetScope];
    expect(callerObjs.some(isFrozen)).toBe(false);
    expect(targetCase).toMatchObject({ expected: "allow", targetScope: SMOKE });
  });
});
