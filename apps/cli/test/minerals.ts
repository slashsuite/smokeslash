import {
  CHECK_IDS,
  type CheckSmokeOwner,
  type DeploymentHost,
  type SmokeRun,
} from "../src/verify/index.ts";
export const event = {
  status: "success",
  deploymentId: "d1",
  origin: "http://127.0.0.1:9123",
  revision: "abc",
} as const;

export function fixture() {
  const claims = new Set<string>();
  const bins = new Map([["uat", ["cobalt"]]]);
  const runs: SmokeRun[] = [];
  const receipts = new Map<string, string[]>();
  const retention = new Map<string, { deadline: number; snapshot: string }>();
  const actions = new Map<string, number>();
  const journeys = new Set<string>();

  const removed = new WeakSet<SmokeRun>();
  const properties = new Set<string>();

  function snapshot({ workspaceId, runId }: SmokeRun) {
    return JSON.stringify([bins.get(workspaceId), receipts.get(runId)]);
  }

  function inventoryMatches() {
    const owners = new Set(runs.map((run) => run.workspaceId));
    owners.add("uat");
    if (
      JSON.stringify(bins.get("uat")) !== JSON.stringify(["cobalt"]) ||
      [...bins.keys()].some((id) => !owners.has(id)) ||
      [...receipts.keys()].some((id) => !runs.some((run) => run.runId === id))
    )
      return false;
    return runs.every((run) => {
      const { runId } = run;
      const retained = retention.get(runId);
      if (retained) return snapshot(run) === retained.snapshot;
      const samples = journeys.has(runId) ? ["amber"] : [];
      const captures = journeys.has(runId) ? [runId + ":amber"] : [];
      const count = actions.get(runId) ?? 0;
      for (let i = 0; i < count; i++) samples.push("ruby");
      return snapshot(run) === JSON.stringify([samples, captures]);
    });
  }

  async function recordRuby(run: SmokeRun, guard: CheckSmokeOwner) {
    await guard(run, "bombadil");
    bins.get(run.workspaceId)?.push("ruby");
    actions.set(run.runId, (actions.get(run.runId) ?? 0) + 1);
  }

  const host: DeploymentHost = {
    target: { ...event, mode: "offline" },
    async claim(id) {
      if (claims.has(id)) return "duplicate";
      claims.add(id);
      return "claimed";
    },
    async provision(run) {
      runs.push(run);
      bins.set(run.workspaceId, []);
      receipts.set(run.runId, []);
    },
    async inspect(run) {
      return {
        ...run,
        active: runs.includes(run) && !retention.has(run.runId) && Date.now() < run.expiresAt,
        isolated: bins.has(run.workspaceId),
        captureOnly: true,
        fakesReady: true,
      };
    },
    async journey(run, guard) {
      await guard(run, "journey");
      journeys.add(run.runId);
      bins.get(run.workspaceId)?.push("amber");
      receipts.get(run.runId)?.push(run.runId + ":amber");
      return true;
    },
    async explore(run, guard) {
      await guard(run, "bombadil");
      const samples = bins.get(run.workspaceId);
      if (!samples) return false;
      await recordRuby(run, guard);
      await guard(run, "bombadil");
      if (samples.at(-1) === "ruby") properties.add(run.runId);
      return true;
    },
    async evidence(run) {
      const samples = bins.get(run.workspaceId) ?? [];
      return {
        ...run,
        journeyCompleted: samples[0] === "amber",
        actions: actions.get(run.runId) ?? 0,
        properties: Number(properties.has(run.runId)),
        reportLeaks: samples.filter((x) => x !== "amber" && x !== "ruby").length,
        foreignWrites: Number(!inventoryMatches()),
        expectedReceipts: 1,
        matchedReceipts:
          receipts.get(run.runId)?.filter((x) => x === run.runId + ":amber").length ?? 0,
        unexpectedDeliveries: Number(receipts.get(run.runId)?.length !== 1),
      };
    },
    checks(run) {
      const neighbours = runs.filter((owner) => owner !== run);

      return CHECK_IDS.map((id) => ({
        check: { id, required: true },
        run: () => ({
          id,
          status: "passed",
          checkedCount: Number(
            id !== "ownership-cleanup" ||
              (!bins.has(run.workspaceId) &&
                !receipts.has(run.runId) &&
                neighbours.every((owner) => runs.includes(owner) || removed.has(owner)) &&
                inventoryMatches()),
          ),
        }),
      }));
    },
    async cleanup(run, guard) {
      await guard(run, "cleanup");
      return remove(run);
    },
    async retain(run, deadline) {
      if (runs.includes(run)) retention.set(run.runId, { deadline, snapshot: snapshot(run) });
    },
  };
  function remove(run: SmokeRun) {
    const index = runs.indexOf(run);
    if (index < 0) return false;
    runs.splice(index, 1);

    removed.add(run);
    actions.delete(run.runId);
    properties.delete(run.runId);
    journeys.delete(run.runId);
    receipts.delete(run.runId);
    retention.delete(run.runId);
    return bins.delete(run.workspaceId);
  }
  function sweep(now: number) {
    for (const run of runs.slice()) {
      if (now >= (retention.get(run.runId)?.deadline ?? run.expiresAt)) remove(run);
    }
  }
  return { host, bins, receipts, runs, retention, claims, sweep, recordRuby };
}
