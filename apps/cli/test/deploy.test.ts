import { expect, test, vi } from "vitest";
import { verifyDeployment } from "../src/verify/index.ts";
import { event, fixture } from "./minerals.ts";
test("concurrent manual and automatic notifications share a single claim across retries", async () => {
  const { host, runs, claims } = fixture();
  const provision = vi.spyOn(host, "provision");
  const results = await Promise.all([
    verifyDeployment(event, host),
    verifyDeployment({ ...event }, host),
  ]);
  expect(results.map((r) => r.verdict).toSorted()).toEqual(["duplicate", "verified"]);
  expect(await verifyDeployment(event, host)).toMatchObject({ verdict: "duplicate", exitCode: 1 });
  expect(provision).toHaveBeenCalledTimes(1);
  expect(runs).toHaveLength(0);
  expect(claims.size).toBe(1);
});

test("overlapping deployments keep their samples and captures away from UAT and one another", async () => {
  const { host, bins, runs, receipts } = fixture();
  const both = Promise.withResolvers<void>();
  const journey = host.journey.bind(host);
  let entered = 0;
  host.journey = async (run, guard) => {
    await journey(run, guard);
    if (++entered === 2) both.resolve();
    await both.promise;
    expect(new Set(runs.map((r) => r.workspaceId)).size).toBe(2);
    expect([...bins.values()]).toEqual([["cobalt"], ["amber"], ["amber"]]);
    expect([...receipts.values()]).toEqual(runs.map((item) => [item.runId + ":amber"]));
    return true;
  };
  const results = await Promise.all(
    ["d1", "d2"].map((deploymentId) => verifyDeployment({ ...event, deploymentId }, host)),
  );
  expect(runs).toHaveLength(0);
  for (const result of results)
    expect(result).toMatchObject({
      verdict: "verified",
      exitCode: 0,
      report: { counts: { passed: 6 } },
    });
  expect([...bins]).toEqual([["uat", ["cobalt"]]]);
  expect(receipts.size).toBe(0);
});

test.each([
  { revision: "old" },
  { origin: "http://127.0.0.1:9124" },
  { origin: event.origin + "/" },
  { deploymentId: "" },
  { status: "failed" as const },
])("refuses invalid or unsuccessful events before claim %j", async (change) => {
  const { host, claims } = fixture();
  expect((await verifyDeployment({ ...event, ...change }, host)).exitCode).toBe(1);
  expect(claims.size).toBe(0);
});

test.each([
  { origin: "https://example.org" },
  { origin: "http://user:password@127.0.0.1:9123" },
  { origin: event.origin + "?secret" },
])("rejects even configured nonlocal or credential-bearing destinations", async (change) => {
  const { host, claims } = fixture();
  const result = await verifyDeployment(
    { ...event, ...change },
    { ...host, target: { ...host.target, ...change } },
  );
  expect(result.exitCode).toBe(1);
  expect(JSON.stringify(result)).not.toContain(change.origin);
  expect(claims.size).toBe(0);
});

test.each([
  { revision: "old" },
  { active: false },
  { isolated: false },
  { captureOnly: false },
  { fakesReady: false },
  { workspaceId: "uat" },
  { origin: "http://127.0.0.1:1" },
])("broken guard prevents first write %j", async (change) => {
  const { host, bins, runs } = fixture();
  const inspect = host.inspect.bind(host);
  host.inspect = async (run) => ({ ...(await inspect(run)), ...change });
  expect((await verifyDeployment(event, host)).phase).toBe("journey");
  expect(bins.get(runs[0]!.workspaceId)).toEqual([]);
});

test("a guard failure swallowed inside exploration stays fatal", async () => {
  const { host } = fixture();
  host.explore = async (_, guard) => {
    const inspect = host.inspect.bind(host);
    host.inspect = async (run) => ({ ...(await inspect(run)), active: false });
    await guard().catch(() => undefined);
    host.inspect = inspect;
    await guard();
    return true;
  };
  expect((await verifyDeployment(event, host)).phase).toBe("bombadil");
});

test("expired session fails during exploration", async () => {
  const { host } = fixture();
  const now = vi.spyOn(Date, "now");
  try {
    host.explore = async (run, guard) => {
      now.mockReturnValue(run.expiresAt);
      await guard();
      return true;
    };
    expect((await verifyDeployment(event, host)).phase).toBe("bombadil");
  } finally {
    now.mockRestore();
  }
});

test.each([
  { actions: 0 },
  { properties: 0 },
  { journeyCompleted: false },
  { reportLeaks: 1 },
  { foreignWrites: 1 },
  { unexpectedDeliveries: 1 },
  { matchedReceipts: 0 },
  { runId: "another" },
  { workspaceId: "uat" },
  { revision: "old" },
])("independent evidence rejects %j", async (change) => {
  const { host, retention, runs, bins } = fixture();
  const evidence = host.evidence.bind(host);
  host.evidence = async (run) => ({ ...(await evidence(run)), ...change });
  expect(await verifyDeployment(event, host)).toMatchObject({ phase: "proof", exitCode: 1 });
  const run = runs[0]!;
  expect(retention.get(run.runId)).toBe(run.expiresAt + 86400000);
  expect(bins.has(run.workspaceId)).toBe(true);
});

test.each(["report", "receipt"])(
  "detects corrupt %s from the store after successful exploration",
  async (fault) => {
    const { host, bins, receipts } = fixture();
    const explore = host.explore.bind(host);
    host.explore = async (run, guard) => {
      await explore(run, guard);
      if (fault === "report") bins.get(run.workspaceId)?.push("cobalt");
      else receipts.clear();
      return true;
    };
    expect((await verifyDeployment(event, host)).phase).toBe("proof");
  },
);

test("skipped checks, skipped exploration and failed cleanup cannot verify", async () => {
  const { host } = fixture();
  expect(
    (await verifyDeployment(event, { ...host, checks: (run) => host.checks(run).slice(1) })).phase,
  ).toBe("checks");
  expect(
    (
      await verifyDeployment(
        { ...event, deploymentId: "d2" },
        { ...host, explore: async () => true },
      )
    ).phase,
  ).toBe("bombadil");
  host.cleanup = async () => true;
  expect((await verifyDeployment({ ...event, deploymentId: "d3" }, host)).report?.exitCode).toBe(1);
  host.cleanup = async () => {
    throw Error("private-session");
  };
  const result = await verifyDeployment({ ...event, deploymentId: "d4" }, host);
  expect(result).toMatchObject({ phase: "cleanup", exitCode: 1 });
  expect(JSON.stringify(result)).not.toContain("private-session");
});

test("missing evidence provider fails before claiming or writing", async () => {
  const { host, claims } = fixture();
  Reflect.deleteProperty(host, "evidence");
  expect((await verifyDeployment(event, host)).exitCode).toBe(1);
  expect(claims.size).toBe(0);
});

test("the host sweeps abandoned and retained samples independently of the worker", async () => {
  const { host, runs, sweep, bins, retention } = fixture();
  const abandoned = {
    ...event,
    kind: "smoke",
    runId: "abandoned",
    workspaceId: "lost",
    expiresAt: Date.now() + 1000,
  } as const;
  await host.provision(abandoned);
  const explore = host.explore.bind(host);
  host.explore = async (run, guard) => {
    await explore(run, guard);
    return false;
  };
  await verifyDeployment(event, host);
  const failed = runs[1]!;
  expect((await host.inspect(failed)).active).toBe(false);
  sweep(abandoned.expiresAt);
  expect(bins.has("lost")).toBe(false);
  expect(bins.has(failed.workspaceId)).toBe(true);
  sweep(failed.expiresAt + 86400000);
  expect([...bins]).toEqual([["uat", ["cobalt"]]]);
  expect(retention.size).toBe(0);
  expect(await host.evidence(failed)).toMatchObject({
    actions: 0,
    properties: 0,
    journeyCompleted: false,
  });
  expect(runs).toHaveLength(0);
  expect((await verifyDeployment(event, host)).verdict).toBe("duplicate");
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
    host.cleanup = async (run) => {
      bins.delete(id);
      return cleanup(run);
    };
    expect(await verifyDeployment(event, host)).toMatchObject({
      exitCode: 1,
      phase: "cleanup",
      report: { exitCode: 1 },
    });
  },
);

test("a capture under a foreign owner blocks verification", async () => {
  const { host, receipts } = fixture();
  const explore = host.explore.bind(host);
  host.explore = async (run, guard) => {
    receipts.set("other", ["amber"]);
    return explore(run, guard);
  };
  expect(await verifyDeployment(event, host)).toMatchObject({ exitCode: 1, phase: "proof" });
});

test("journey samples cannot substitute for Bombadil coverage", async () => {
  const { host, bins } = fixture();
  const journey = host.journey.bind(host);
  host.journey = async (run, guard) => {
    await journey(run, guard);
    bins.get(run.workspaceId)?.push("ruby");
    return true;
  };
  host.explore = async (_, guard) => {
    await guard();
    return true;
  };
  expect(await verifyDeployment(event, host)).toMatchObject({ exitCode: 1, phase: "proof" });
});

test("foreign writes during exploration fail before cleanup", async () => {
  const { host, bins } = fixture();
  const explore = host.explore.bind(host);
  host.explore = async (run, guard) => {
    bins.set("other", ["ruby"]);
    return explore(run, guard);
  };
  expect(await verifyDeployment(event, host)).toMatchObject({ exitCode: 1, phase: "proof" });
});

test("a neighbour can provision and write during cleanup", async () => {
  const { host } = fixture();
  const cleanup = host.cleanup.bind(host);
  let other: ReturnType<typeof verifyDeployment> | undefined;
  host.cleanup = async (run) => {
    if (run.deploymentId === event.deploymentId) {
      other = verifyDeployment({ ...event, deploymentId: "next" }, host);
      await Promise.resolve();
    }
    return cleanup(run);
  };
  const first = await verifyDeployment(event, host);
  expect([first.phase, (await other)?.phase]).toEqual(["complete", "complete"]);
});

test("cleanup cannot remove another owner's workspace and registration together", async () => {
  const { host, bins } = fixture();
  const neighbour = otherWorkspace();
  await host.provision(neighbour);
  const cleanup = host.cleanup.bind(host);
  host.cleanup = async (run) => {
    await cleanup(neighbour);
    return cleanup(run);
  };
  expect(await verifyDeployment(event, host)).toMatchObject({ exitCode: 1, phase: "cleanup" });
  expect(bins.has("other")).toBe(true);
});

test("cleanup failure after removal leaves no orphaned retention record", async () => {
  const { host, retention, sweep } = fixture();
  const cleanup = host.cleanup.bind(host);
  host.cleanup = async (run) => {
    await cleanup(run);
    return false;
  };
  expect((await verifyDeployment(event, host)).exitCode).toBe(1);
  sweep(Infinity);
  expect(retention.size).toBe(0);
});
