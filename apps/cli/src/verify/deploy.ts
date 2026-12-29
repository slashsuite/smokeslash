import { isLocalOrigin } from "./bombadil.ts";
import { executeReleaseVerify, executeVerify } from "./command.ts";
import { CHECK_IDS, createAdapterRunner, type VerifyCheckAdapter } from "./runner.ts";
import type { VerifyReport } from "./types.ts";

export interface Deployment {
  readonly deploymentId: string;
  readonly origin: string;
  readonly revision: string;
}

export interface SmokeRun extends Deployment {
  readonly kind: "smoke";
  readonly workspaceId: string;
  readonly runId: string;
  readonly expiresAt: number;
}

export interface SmokeGuard extends SmokeRun {
  readonly isolated: boolean;
  readonly active: boolean;
  readonly captureOnly: boolean;
  readonly fakesReady: boolean;
}

export interface SmokeProof extends SmokeRun {
  readonly journeyCompleted: boolean;
  readonly actions: number;
  readonly properties: number;
  readonly reportLeaks: number;
  readonly foreignWrites: number;
  readonly expectedReceipts: number;
  readonly matchedReceipts: number;
  readonly unexpectedDeliveries: number;
}

type Effect = "journey" | "bombadil" | "cleanup";
export type CheckSmokeOwner = (owner: SmokeRun, effect: Effect) => Promise<void>;

export interface DeploymentHost {
  readonly target: { origin: string; revision: string; mode: "offline" };
  claim(deploymentId: string): Promise<"claimed" | "duplicate">;
  provision(run: SmokeRun): Promise<void>;
  inspect(run: SmokeRun): Promise<SmokeGuard>;
  journey(run: SmokeRun, guard: CheckSmokeOwner): Promise<boolean>;
  explore(run: SmokeRun, guard: CheckSmokeOwner): Promise<boolean>;
  evidence(run: SmokeRun): Promise<SmokeProof>;
  checks(run: SmokeRun): readonly VerifyCheckAdapter[];
  cleanup(run: SmokeRun, guard: CheckSmokeOwner): Promise<boolean>;
  retain(run: SmokeRun, deleteBy: number): Promise<void>;
}

export interface DeploymentResult {
  readonly verdict: "verified" | "unverified" | "duplicate" | "ignored";
  readonly exitCode: 0 | 1;
  readonly phase:
    | "event"
    | "claim"
    | "provision"
    | "journey"
    | "bombadil"
    | "proof"
    | "checks"
    | "cleanup"
    | "retention"
    | "complete";
  readonly report?: VerifyReport;
  readonly coverage?: { actions: number; properties: number; receipts: number };
}

function bound(run: SmokeRun, actual: SmokeRun) {
  return (
    actual.kind === "smoke" &&
    actual.deploymentId === run.deploymentId &&
    actual.origin === run.origin &&
    actual.revision === run.revision &&
    actual.workspaceId === run.workspaceId &&
    actual.runId === run.runId &&
    actual.expiresAt === run.expiresAt &&
    Date.now() < run.expiresAt
  );
}

function positive(value: number) {
  return Number.isSafeInteger(value) && value > 0;
}

function complete(report: VerifyReport, ids: readonly string[]) {
  return (
    report.exitCode === 0 &&
    report.checks.length === ids.length &&
    ids.every((id) =>
      report.checks.some(
        (entry) =>
          entry.id === id &&
          entry.required &&
          entry.status === "passed" &&
          positive(entry.checkedCount) &&
          entry.violationCount === 0,
      ),
    )
  );
}

function requireTrue(value: unknown) {
  if (value !== true) throw new Error();
}

function checkTarget(event: Deployment, target: DeploymentHost["target"]) {
  const { deploymentId, origin, revision } = event;
  requireTrue(typeof deploymentId === "string" && deploymentId.trim().length > 0);
  requireTrue(typeof revision === "string" && revision.trim().length > 0);
  requireTrue(
    target.mode === "offline" &&
      origin === target.origin &&
      revision === target.revision &&
      isLocalOrigin(origin),
  );
}

function createGuard(host: DeploymentHost, scope: SmokeRun) {
  let broken = false;
  let active: Effect | undefined;
  async function guard(owner: SmokeRun, effect: Effect) {
    try {
      requireTrue(owner === scope && active === effect);
      const state = await host.inspect(scope);
      requireTrue(!broken && active === effect && bound(scope, state));
      for (const flag of [state.isolated, state.active, state.captureOnly, state.fakesReady])
        requireTrue(flag);
    } catch {
      broken = true;
      throw new Error("Smoke guard failed");
    }
  }
  async function perform(scenario: DeploymentHost["journey"], effect: Effect) {
    active = effect;
    let checked = false;
    try {
      await guard(scope, effect);
      const check: CheckSmokeOwner = async (owner, requested) => {
        if (requested !== effect) {
          broken = true;
          throw new Error("Wrong smoke phase");
        }
        await guard(owner, requested);
        checked = true;
      };
      requireTrue(await scenario(scope, check));
      requireTrue(!broken && checked);
      if (effect !== "cleanup") await guard(scope, effect);
    } finally {
      active = undefined;
    }
  }
  return { perform, intact: () => !broken };
}

function coverage(scope: SmokeRun, proof: SmokeProof) {
  const { actions, properties, matchedReceipts } = proof;
  requireTrue(bound(scope, proof));
  requireTrue(proof.journeyCompleted);
  requireTrue(positive(actions) && positive(properties));
  requireTrue(proof.reportLeaks === 0 && proof.foreignWrites === 0);
  requireTrue(
    positive(matchedReceipts) &&
      matchedReceipts === proof.expectedReceipts &&
      proof.unexpectedDeliveries === 0,
  );
  return { actions, properties, receipts: matchedReceipts };
}

async function preflight(checks: readonly VerifyCheckAdapter[]) {
  const cleanup = checks.find((adapter) => adapter.check.id === "ownership-cleanup");
  requireTrue(checks.length === CHECK_IDS.length);
  const before = checks.filter((adapter) => adapter !== cleanup);
  const ids = CHECK_IDS.filter((id) => id !== "ownership-cleanup");
  if (!cleanup || !cleanup.check.required || before.length !== ids.length) throw new Error();
  const runner = createAdapterRunner(before);
  const registeredChecks = runner.registeredChecks;
  requireTrue(
    ids.every((id) => registeredChecks.some((check) => check.id === id && check.required)),
  );
  const results = await runner.run();
  const { report } = await executeVerify({ registeredChecks, run: () => results });
  const ownership = createAdapterRunner([cleanup]);
  return {
    report,
    valid: complete(report, ids),
    finish: () =>
      executeReleaseVerify({
        registeredChecks: [...registeredChecks, ...ownership.registeredChecks],
        run: async () => [...results, ...(await ownership.run())],
      }),
  };
}

type Progress = {
  phase: DeploymentResult["phase"];
  coverage?: NonNullable<DeploymentResult["coverage"]>;
  report?: VerifyReport;
};

async function exercise(host: DeploymentHost, scope: SmokeRun, progress: Progress) {
  await host.provision(scope);
  const { perform, intact } = createGuard(host, scope);
  progress.phase = "journey";
  await perform(host.journey.bind(host), "journey");
  progress.phase = "bombadil";
  await perform(host.explore.bind(host), "bombadil");
  progress.phase = "proof";
  progress.coverage = coverage(scope, await host.evidence(scope));
  progress.phase = "checks";
  const checks = await preflight(host.checks(scope));
  if (!checks.valid) {
    progress.report = checks.report;
    throw new Error();
  }
  progress.phase = "cleanup";
  await perform(host.cleanup.bind(host), "cleanup");
  progress.report = (await checks.finish()).report;
  requireTrue(intact() && complete(progress.report, CHECK_IDS) && Date.now() < scope.expiresAt);
  progress.phase = "complete";
}

export async function verifyDeployment(
  event: Deployment & { status: "success" | "failed" | "pending" },
  host: DeploymentHost,
): Promise<DeploymentResult> {
  const progress: Progress = { phase: "event" };
  let run: SmokeRun | undefined;
  try {
    const { status, deploymentId, origin, revision } = event;
    if (status === "failed" || status === "pending")
      return { verdict: "ignored", exitCode: 1, ...progress };
    requireTrue(status === "success");
    checkTarget({ deploymentId, origin, revision }, host.target);
    for (const key of [
      "claim",
      "provision",
      "inspect",
      "journey",
      "explore",
      "evidence",
      "checks",
      "cleanup",
      "retain",
    ] as const)
      requireTrue(typeof host[key] === "function");
    progress.phase = "claim";
    const claim = await host.claim(deploymentId);
    if (claim === "duplicate") return { verdict: "duplicate", exitCode: 1, ...progress };
    requireTrue(claim === "claimed");
    progress.phase = "provision";
    run = Object.freeze({
      deploymentId,
      origin,
      revision,
      kind: "smoke",
      workspaceId: crypto.randomUUID(),
      runId: crypto.randomUUID(),
      expiresAt: Date.now() + 300000,
    });
    await exercise(host, run, progress);
    return { verdict: "verified", exitCode: 0, ...progress };
  } catch {
    if (run) {
      try {
        await host.retain(run, run.expiresAt + 86400000);
      } catch {
        progress.phase = "retention";
      }
    }
    return { verdict: "unverified", exitCode: 1, ...progress };
  }
}
