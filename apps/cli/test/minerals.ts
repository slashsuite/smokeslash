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
      bins.get(run.workspaceId)?.push("amber");
      receipts.get(run.runId)?.push("amber");
      return true;
    },
    async explore(run, guard) {
      await guard();
      bins.get(run.workspaceId)?.push("ruby");
      return true;
    },
    async evidence(run) {
      const samples = bins.get(run.workspaceId) ?? [];
      return {
        ...run,
        journeyCompleted: samples[0] === "amber",
        actions: samples.filter((x) => x === "ruby").length,
        properties: Number(samples.at(-1) === "ruby"),
        reportLeaks: samples.filter((x) => x === "cobalt").length,
        foreignWrites: Number(bins.get("uat")?.join() !== "cobalt"),
        expectedReceipts: 1,
        matchedReceipts: receipts.get(run.runId)?.filter((x) => x === "amber").length ?? 0,
        unexpectedDeliveries: receipts.get(run.runId)?.filter((x) => x !== "amber").length ?? 0,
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
              (!bins.has(run.workspaceId) &&
                !receipts.has(run.runId) &&
                bins.get("uat")?.join() === "cobalt"),
          ),
        }),
      }));
    },
    async cleanup(run) {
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
  return { host, bins, receipts, runs, retention, claims, sweep };
}
