import { expect, test } from "vitest";
import { verifyDeployment } from "../src/verify/index.ts";
import { event, fixture } from "./minerals.ts";

test("two approved concurrent sessions cannot swap cleanup targets", async () => {
  const { host, runs } = fixture();
  const cleanup = host.cleanup.bind(host);
  host.cleanup = async (run, guard) =>
    cleanup(
      runs.find((owner) => owner !== run)!,
      guard,
    );
  const results = await Promise.all(
    ["a", "b"].map((deploymentId) => verifyDeployment({ ...event, deploymentId }, host)),
  );
  expect(results.map((result) => result.verdict)).toEqual(["unverified", "unverified"]);
  expect(runs).toHaveLength(2);
});

test("the initiating session cannot log actions for a neighbour", async () => {
  const { host, bins, recordRuby } = fixture();
  const other = {
    ...event,
    kind: "smoke",
    workspaceId: "other",
    runId: "other",
    expiresAt: Date.now() + 300000,
  } as const;
  await host.provision(other);
  const explore = host.explore.bind(host);
  host.explore = async (run, guard) => {
    await explore(run, guard);
    await recordRuby(other, guard);
    return true;
  };
  expect((await verifyDeployment(event, host)).exitCode).toBe(1);
  expect(bins.get("other")).toEqual([]);
});

function otherWorkspace() {
  return {
    ...event,
    kind: "smoke",
    workspaceId: "other",
    runId: "other-run",
    expiresAt: Date.now() + 300000,
  } as const;
}
test.each(["uat", "other"])(
  "deleting %s during cleanup fails independent ownership verification",
  async (id) => {
    const { host, bins } = fixture();
    await host.provision(otherWorkspace());
    const cleanup = host.cleanup.bind(host);
    host.cleanup = async (run, guard) => {
      bins.delete(id);
      return cleanup(run, guard);
    };
    expect(await verifyDeployment(event, host)).toMatchObject({
      exitCode: 1,
      phase: "cleanup",
      report: { exitCode: 1 },
    });
  },
);

test("cleanup cannot remove another owner's workspace and registration together", async () => {
  const { host, bins } = fixture();
  const neighbour = otherWorkspace();
  await host.provision(neighbour);
  const cleanup = host.cleanup.bind(host);
  host.cleanup = async (run, guard) => {
    await cleanup(neighbour, guard);
    return cleanup(run, guard);
  };
  expect(await verifyDeployment(event, host)).toMatchObject({ exitCode: 1, phase: "cleanup" });
  expect(bins.has("other")).toBe(true);
});

test("cleanup failure after removal leaves no orphaned retention record", async () => {
  const { host, retention, sweep } = fixture();
  const cleanup = host.cleanup.bind(host);
  host.cleanup = async (run, guard) => {
    await cleanup(run, guard);
    return false;
  };
  expect((await verifyDeployment(event, host)).exitCode).toBe(1);
  sweep(Infinity);
  expect(retention.size).toBe(0);
});

test("exploration performed during the journey cannot cover skipped Bombadil work", async () => {
  const { host } = fixture();
  const journey = host.journey.bind(host);
  const explore = host.explore.bind(host);
  host.journey = async (run, guard) => (await journey(run, guard)) && explore(run, guard);
  host.explore = async (run, guard) => {
    await guard(run, "bombadil");
    return true;
  };
  expect((await verifyDeployment(event, host)).exitCode).toBe(1);
});

test("a rejected guard during the final ownership check blocks verification", async () => {
  const { host } = fixture();
  const cleanup = host.cleanup.bind(host);
  const checks = host.checks.bind(host);
  let late: (() => Promise<void>) | undefined;
  host.cleanup = (run, guard) => {
    late = () => guard(run, "cleanup").catch(() => undefined);
    return cleanup(run, guard);
  };
  host.checks = (run) =>
    checks(run).map((adapter) => ({
      ...adapter,
      run: async () => {
        await late?.();
        return adapter.run();
      },
    }));
  expect((await verifyDeployment(event, host)).exitCode).toBe(1);
});

test("retained missing captures do not block the next healthy run", async () => {
  const { host, receipts } = fixture();
  const explore = host.explore.bind(host);
  host.explore = async (run, guard) => {
    await explore(run, guard);
    receipts.get(run.runId)!.length = 0;
    return true;
  };
  expect((await verifyDeployment(event, host)).exitCode).toBe(1);
  host.explore = explore;
  expect((await verifyDeployment({ ...event, deploymentId: "next" }, host)).exitCode).toBe(0);
  expect([...receipts.values()]).toEqual([[]]);
});
