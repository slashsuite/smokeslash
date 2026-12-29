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
  const actions = new Set<string>();
  const properties = new Set<string>();

  // Exclude only explicit, successful concurrent removals from the expected inventory.
  function inventory(samples: Map<string, string[]>, captures: Map<string, string[]>) {
    const remaining = [...samples].filter(
      ([id]) => !runs.some((r) => r.workspaceId === id && cleaned.has(r.runId)),
    );
    return JSON.stringify([remaining, [...captures].filter(([id]) => !cleaned.has(id))]);
  }

  function unexpectedDeliveries() {
    return [...receipts].filter(
      ([id, values]) =>
        !runs.some((run) => run.runId === id) ||
        values.some((value) => value !== id + ":amber") ||
        values.length > 1,
    ).length;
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
      bins.get(run.workspaceId)?.push("amber");
      receipts.get(run.runId)?.push(run.runId + ":amber");
      return true;
    },
    async explore(run, guard) {
      await guard();
      const samples = bins.get(run.workspaceId);
      if (!samples) return false;
      samples.push("ruby");
      actions.add(run.runId);
      await guard();
      if (samples.at(-1) === "ruby") properties.add(run.runId);
      return true;
    },
    async evidence(run) {
      const samples = bins.get(run.workspaceId) ?? [];
      return {
        ...run,
        journeyCompleted: samples[0] === "amber",
        actions: Number(actions.has(run.runId)),
        properties: Number(properties.has(run.runId)),
        reportLeaks: samples.filter((x) => x !== "amber" && x !== "ruby").length,
        foreignWrites: Number(bins.get("uat")?.join() !== "cobalt"),
        expectedReceipts: 1,
        matchedReceipts:
          receipts.get(run.runId)?.filter((x) => x === run.runId + ":amber").length ?? 0,
        unexpectedDeliveries: unexpectedDeliveries(),
      };
    },
    checks(run) {
      const before = structuredClone(bins);
      const captured = structuredClone(receipts);
      return CHECK_IDS.map((id) => ({
        check: { id, required: true },
        run: () => ({
          id,
          status: "passed",
          checkedCount: Number(
            id !== "ownership-cleanup" ||
              (!bins.has(run.workspaceId) &&
                !receipts.has(run.runId) &&
                inventory(before, captured) === JSON.stringify([[...bins], [...receipts]])),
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
  return { host, bins, receipts, runs, retention, claims, sweep };
}
