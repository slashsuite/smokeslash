import { describe, expect, it } from "vitest";
import {
  DECLARED_TABLES_AND_GRANTS_CHECK_ID,
  createDeclaredTablesAndGrantsAdapter,
  evaluateDeclaredTablesAndGrants,
  type DeclaredTableKind,
  type DeclaredTableRequirement,
  type DeclaredTablesAndGrantsInput,
  type GrantsCheckCounts,
  type GrantsCheckEvaluation,
  type GrantsIssueCode,
  type GrantsMetadataEvidence,
  type GrantsMetadataReader,
  type RuntimeRoleEvidence,
  type TableGrantsEvidence,
  type TablePrivilege,
} from "../src/verify/grants.ts";
import { buildVerifyReport } from "../src/verify/model.ts";
import { createAdapterRunner } from "../src/verify/runner.ts";

const ROLE = "app_runtime";
const OWNER = "smokeslash_migrator";

const makeTable = (
  table: string,
  effectivePrivileges: readonly TablePrivilege[],
  overrides: Partial<TableGrantsEvidence> = {},
): TableGrantsEvidence => ({
  schema: "public",
  table,
  ownerRole: OWNER,
  rlsEnabled: false,
  forceRls: false,
  hasRestrictivePolicy: false,
  effectivePrivileges,
  ...overrides,
});

function makeDeclaredTables(): readonly DeclaredTableRequirement[] {
  const p: DeclaredTableKind = "protected";
  const l: DeclaredTableKind = "lifecycle";
  const e: DeclaredTableKind = "exempted";
  return [
    {
      schema: "public",
      table: "notes",
      kind: p,
      allowedPrivileges: ["SELECT", "INSERT", "UPDATE", "DELETE"],
    },
    {
      schema: "public",
      table: "smokeslash_workspace",
      kind: l,
      allowedPrivileges: ["SELECT", "UPDATE"],
    },
    { schema: "public", table: "smokeslash_member", kind: l, allowedPrivileges: ["SELECT"] },
    { schema: "public", table: "iso_currencies", kind: e, allowedPrivileges: ["SELECT"] },
  ];
}

const makeSafeRole = (overrides: Partial<RuntimeRoleEvidence> = {}): RuntimeRoleEvidence => ({
  name: ROLE,
  isSuperuser: false,
  bypassRls: false,
  canCreateSchema: false,
  canAssumeElevatedRole: false,
  ...overrides,
});

const makeSafeTables = (): TableGrantsEvidence[] => [
  makeTable("notes", ["SELECT", "INSERT", "UPDATE", "DELETE"], {
    rlsEnabled: true,
    forceRls: true,
    hasRestrictivePolicy: true,
  }),
  makeTable("smokeslash_workspace", ["SELECT", "UPDATE"]),
  makeTable("smokeslash_member", ["SELECT"]),
  makeTable("iso_currencies", ["SELECT"]),
];

const makeEvidence = (
  roleOverrides: Partial<RuntimeRoleEvidence> = {},
  tables: readonly TableGrantsEvidence[] = makeSafeTables(),
): GrantsMetadataEvidence => ({ runtimeRole: makeSafeRole(roleOverrides), tables });

function makeInput(
  evidence: GrantsMetadataEvidence,
  overrides: Partial<DeclaredTablesAndGrantsInput> = {},
): DeclaredTablesAndGrantsInput {
  const readMetadata: GrantsMetadataReader = () => evidence;
  return {
    declaredTables: makeDeclaredTables(),
    expectedRuntimeRole: ROLE,
    readMetadata,
    ...overrides,
  };
}

describe("declared-tables-and-grants verification check", () => {
  it("fails closed when reading table declarations throws", async () => {
    const adapter = createDeclaredTablesAndGrantsAdapter({
      get declaredTables(): never {
        throw new Error("private");
      },
      readMetadata: () => null,
    });
    expect(await adapter.run()).toMatchObject({
      status: "failed",
      reasonCode: "check_execution_error",
      checkedCount: 0,
    });
  });

  it("passes when runtime role, RLS, ownership and effective privileges match repo conventions", async () => {
    const evaluation: GrantsCheckEvaluation = await evaluateDeclaredTablesAndGrants(
      makeInput(makeEvidence()),
    );
    const expectedCounts: GrantsCheckCounts = {
      declared: 4,
      observed: 4,
      matched: 4,
      missing: 0,
      undeclared: 0,
      duplicate: 0,
      roleViolations: 0,
      rlsViolations: 0,
      privilegeViolations: 0,
      malformed: 0,
    };
    expect(evaluation.passed).toBe(true);
    expect(evaluation.checkedCount).toBe(4);
    expect(evaluation.violationCount).toBe(0);
    expect(evaluation.issues).toEqual([]);
    expect(evaluation.counts).toEqual(expectedCounts);
    expect(evaluation.result).toEqual({
      id: DECLARED_TABLES_AND_GRANTS_CHECK_ID,
      status: "passed",
      checkedCount: 4,
    });
  });

  it("integrates with createAdapterRunner and buildVerifyReport", async () => {
    const adapter = createDeclaredTablesAndGrantsAdapter(makeInput(makeEvidence()));
    const runner = createAdapterRunner([adapter]);
    const report = buildVerifyReport(runner.registeredChecks, await runner.run());
    expect(report.verdict).toBe("passed");
    expect(report.exitCode).toBe(0);
    expect(report.checks[0]?.id).toBe(DECLARED_TABLES_AND_GRANTS_CHECK_ID);
    expect(report.checks[0]?.checkedCount).toBe(4);
  });

  it("rejects unsafe runtime role capabilities, role mismatch, and table ownership", async () => {
    const unsafeCases: Partial<RuntimeRoleEvidence>[] = [
      { isSuperuser: true },
      { bypassRls: true },
      { canCreateSchema: true },
      { canAssumeElevatedRole: true },
    ];
    const results = await Promise.all(
      unsafeCases.map((o) => evaluateDeclaredTablesAndGrants(makeInput(makeEvidence(o)))),
    );
    for (const res of results) {
      expect(res.passed).toBe(false);
      expect(res.issues).toContain<GrantsIssueCode>("unsafe_runtime_role");
      expect(res.counts.roleViolations).toBe(1);
      expect(res.result).toMatchObject({ status: "failed", reasonCode: "grant_violation" });
    }
    const mismatch = await evaluateDeclaredTablesAndGrants(
      makeInput(makeEvidence({ name: "other_role" })),
    );
    expect(mismatch.issues).toContain<GrantsIssueCode>("runtime_role_mismatch");

    const ownedTables = makeSafeTables();
    ownedTables[0] = { ...ownedTables[0]!, ownerRole: ROLE };
    const ownedEval = await evaluateDeclaredTablesAndGrants(
      makeInput(makeEvidence({}, ownedTables)),
    );
    expect(ownedEval.issues).toContain<GrantsIssueCode>("runtime_role_owns_table");
    expect(ownedEval.counts.roleViolations).toBe(1);
  });

  it("rejects protected tables missing RLS, FORCE RLS, or restrictive policy", async () => {
    const brokenRls = makeSafeTables();
    brokenRls[0] = {
      ...brokenRls[0]!,
      rlsEnabled: false,
      forceRls: false,
      hasRestrictivePolicy: false,
    };
    const evaluation = await evaluateDeclaredTablesAndGrants(
      makeInput(makeEvidence({}, brokenRls)),
    );
    expect(evaluation.passed).toBe(false);
    expect(evaluation.counts.rlsViolations).toBe(3);
    expect(evaluation.issues).toEqual([
      "rls_not_enabled",
      "rls_not_forced",
      "missing_restrictive_policy",
    ]);
  });

  it("rejects TRUNCATE, exempted writes, missing required grants, and unexpected grants", async () => {
    const withTruncate = makeSafeTables();
    withTruncate[0] = {
      ...withTruncate[0]!,
      effectivePrivileges: ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"],
    };
    expect(
      (await evaluateDeclaredTablesAndGrants(makeInput(makeEvidence({}, withTruncate)))).issues,
    ).toContain<GrantsIssueCode>("forbidden_truncate_grant");

    const exemptedWrite = makeSafeTables();
    exemptedWrite[3] = { ...exemptedWrite[3]!, effectivePrivileges: ["SELECT", "INSERT"] };
    expect(
      (await evaluateDeclaredTablesAndGrants(makeInput(makeEvidence({}, exemptedWrite)))).issues,
    ).toContain<GrantsIssueCode>("exempted_table_write_grant");

    const driftTables = makeSafeTables();
    driftTables[0] = { ...driftTables[0]!, effectivePrivileges: ["SELECT", "INSERT"] };
    driftTables[2] = { ...driftTables[2]!, effectivePrivileges: ["SELECT", "DELETE"] };
    const drift = await evaluateDeclaredTablesAndGrants(makeInput(makeEvidence({}, driftTables)));
    expect(drift.issues).toEqual([
      "missing_required_privilege",
      "missing_required_privilege",
      "unexpected_privilege",
    ]);
    expect(drift.counts.privilegeViolations).toBe(3);
  });

  it("fails closed on unsafe declarations before invoking reader", async () => {
    let readerCalled = false;
    const evaluation = await evaluateDeclaredTablesAndGrants({
      declaredTables: [
        { schema: "public", table: "notes", kind: "protected", allowedPrivileges: ["TRUNCATE"] },
        {
          schema: "public",
          table: "iso_currencies",
          kind: "exempted",
          allowedPrivileges: ["SELECT", "UPDATE"],
        },
      ],
      readMetadata: () => {
        readerCalled = true;
        return makeEvidence();
      },
    });
    expect(readerCalled).toBe(false);
    expect(evaluation.issues).toEqual(["forbidden_truncate_grant", "exempted_table_write_grant"]);
  });

  it("fails closed on missing, undeclared, duplicate, empty, and malformed evidence", async () => {
    expect(
      (
        await evaluateDeclaredTablesAndGrants(
          makeInput(makeEvidence({}, makeSafeTables().slice(0, 3))),
        )
      ).issues,
    ).toEqual(["missing_table_evidence"]);

    const undeclared = await evaluateDeclaredTablesAndGrants(
      makeInput(makeEvidence({}, [...makeSafeTables(), makeTable("secret_audit_log", ["SELECT"])])),
    );
    expect(undeclared.issues).toEqual(["undeclared_table_evidence"]);

    const dup = await evaluateDeclaredTablesAndGrants(
      makeInput(makeEvidence({}, [...makeSafeTables(), makeSafeTables()[0]!])),
    );
    expect(dup.issues).toEqual(["duplicate_table_evidence"]);

    const emptyTables = await evaluateDeclaredTablesAndGrants(makeInput(makeEvidence({}, [])));
    expect(emptyTables.issues).toEqual(["empty_evidence"]);
    expect(emptyTables.counts.missing).toBe(4);

    expect(
      (await evaluateDeclaredTablesAndGrants(makeInput(makeEvidence(), { declaredTables: [] })))
        .issues,
    ).toEqual(["empty_declarations"]);

    expect(
      (
        await evaluateDeclaredTablesAndGrants(
          makeInput(makeEvidence(), {
            declaredTables: [makeDeclaredTables()[0]!, makeDeclaredTables()[0]!],
          }),
        )
      ).issues,
    ).toEqual(["duplicate_declared_table"]);

    expect(
      (
        await evaluateDeclaredTablesAndGrants({
          declaredTables: makeDeclaredTables(),
          readMetadata: () => null,
        })
      ).issues,
    ).toEqual(["missing_evidence"]);

    const malformedRole = await evaluateDeclaredTablesAndGrants({
      declaredTables: makeDeclaredTables(),
      readMetadata: () => ({ runtimeRole: { name: "" }, tables: makeSafeTables() }),
    });
    expect(malformedRole.issues).toContain<GrantsIssueCode>("malformed_runtime_role");
  });

  it("emits only counts and closed codes when reader throws or checks fail", async () => {
    const fakeSecret = "postgres://tenant_secret:supersecret@db.internal:5432/prod";
    const throwingAdapter = createDeclaredTablesAndGrantsAdapter({
      declaredTables: makeDeclaredTables(),
      expectedRuntimeRole: "tenant_secret_role",
      readMetadata: () => {
        throw new Error(fakeSecret);
      },
    });
    const runner = createAdapterRunner([throwingAdapter]);
    const report = buildVerifyReport(runner.registeredChecks, await runner.run());
    const serialized = JSON.stringify(report);
    expect(report.verdict).toBe("failed");
    expect(report.exitCode).toBe(1);
    expect(report.checks[0]?.reasonCode).toBe("check_execution_error");
    expect(serialized).not.toContain("supersecret");
    expect(serialized).not.toContain("tenant_secret");
    expect(serialized).not.toContain("notes");
  });
});
