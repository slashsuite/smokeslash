import { CHECK_IDS, type DeploymentHost, type SmokeRun } from "../src/verify/index.ts";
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
  const retention = new Map<string, number>();
  const cleaned = new Set<string>();
  const actions = new Map<string, number>();
  const journeys = new Set<string>();
  const properties = new Set<string>();

  // Reconstruct the expected inventory from the scenario log, including other active runs.
  function inventoryMatches() {
    const active = runs.filter((run) => !cleaned.has(run.runId));
    if (
      bins.size !== active.length + 1 ||
      receipts.size !== active.length ||
      bins.get("uat")?.join() !== "cobalt"
    )
      return false;
    return active.every(({ runId, workspaceId }) => {
      const samples = journeys.has(runId) ? ["amber"] : [];
      const captures = journeys.has(runId) ? [runId + ":amber"] : [];
      const count = actions.get(runId) ?? 0;
      for (let i = 0; i < count; i++) samples.push("ruby");
      return (
        JSON.stringify(samples) === JSON.stringify(bins.get(workspaceId)) &&
        JSON.stringify(captures) === JSON.stringify(receipts.get(runId))
      );
    });
  }

  function recordRuby(run: SmokeRun) {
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
      await guard();
      journeys.add(run.runId);
      bins.get(run.workspaceId)?.push("amber");
      receipts.get(run.runId)?.push(run.runId + ":amber");
      return true;
    },
    async explore(run, guard) {
      await guard();
      const samples = bins.get(run.workspaceId);
      if (!samples) return false;
      recordRuby(run);
      await guard();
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
      return CHECK_IDS.map((id) => ({
        check: { id, required: true },
        run: () => ({
          id,
          status: "passed",
          checkedCount: Number(
            id !== "ownership-cleanup" ||
              (!bins.has(run.workspaceId) && !receipts.has(run.runId) && inventoryMatches()),
          ),
        }),
      }));
    },
    async cleanup(run) {
      cleaned.add(run.runId);
      receipts.delete(run.runId);
      return bins.delete(run.workspaceId);
    },
    async retain(run, deadline) {
      retention.set(run.runId, deadline);
    },
  };
  async function sweep(now: number) {
    await Promise.all(
      runs.map(async (run) => {
        const deadline = retention.get(run.runId) ?? run.expiresAt;
        if (now >= deadline) {
          await host.cleanup(run);
          retention.delete(run.runId);
        }
      }),
    );
  }
  return { host, bins, receipts, runs, retention, claims, sweep, recordRuby };
}
