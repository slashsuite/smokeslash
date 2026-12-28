import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { run, type CliOptions } from "../src/cli.ts";
import { createAdapterRunner } from "../src/verify/runner.ts";

async function capture(argv: string[], options?: CliOptions) {
  let out = "";
  let err = "";
  const code = await run(argv, { out: (t) => (out += t), err: (t) => (err += t) }, options);
  return { code, out, err };
}

describe("smokeslash", () => {
  it("prints its version", async () => {
    expect(await capture(["--version"])).toEqual({
      code: 0,
      out: `smokeslash ${pkg.version}\n`,
      err: "",
    });
  });

  it("greets by name", async () => {
    expect((await capture(["greet", "Ada"])).out).toBe("Hello, Ada, from SmokeSlash.\n");
  });

  it("exits 2 on a usage error", async () => {
    const result = await capture(["nope"]);
    expect(result.code).toBe(2);
    expect(result.err).toContain("usage:");
  });

  it("prints verify help and exits 0", async () => {
    const result = await capture(["verify", "--help"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("smokeslash verify [--json]");
    expect(result.err).toBe("");
  });

  it("exits 2 on invalid verify arguments", async () => {
    const result = await capture(["verify", "--unknown"]);
    expect(result.code).toBe(2);
    expect(result.out).toBe("");
    expect(result.err).toContain("smokeslash verify [--json]");
  });

  it("defaults verify to unconfigured checks and exits 1 without fabricating passes", async () => {
    const human = await capture(["verify"]);
    expect(human.code).toBe(1);
    expect(human.err).toBe("");
    expect(human.out).toContain("smokeslash verify: INCOMPLETE (exit 1)");
    expect(human.out).toContain("passed=0");
    expect(human.out).toContain("unconfigured=6");
    expect(human.out).toContain("incomplete_required=6");
    expect(human.out).toContain("only registered checks were evaluated");

    const json = await capture(["verify", "--json"]);
    expect(json.code).toBe(1);
    expect(json.err).toBe("");
    const parsed: unknown = JSON.parse(json.out);
    expect(parsed).toMatchObject({
      schemaVersion: 1,
      verdict: "incomplete",
      exitCode: 1,
      counts: {
        registered: 6,
        required: 6,
        passed: 0,
        failed: 0,
        exempted: 0,
        unconfigured: 6,
        unsupported: 0,
        missing: 0,
        incompleteRequired: 6,
        unregistered: 0,
        duplicate: 0,
      },
      scope: {
        registeredChecksOnly: true,
        impliesArbitraryNetworkIsolation: false,
        impliesDownstreamDataIsolation: false,
      },
    });
  });

  it("exits 0 when an injected synthetic runner passes all required checks", async () => {
    const runner = createAdapterRunner([
      {
        check: { id: "declared-tables-and-grants", required: true },
        run: () => ({ id: "declared-tables-and-grants", status: "passed", checkedCount: 4 }),
      },
      {
        check: { id: "queue-propagation", required: true },
        run: () => ({
          id: "queue-propagation",
          status: "exempted",
          reasonCode: "explicitly_exempted_by_policy",
        }),
      },
    ]);

    const result = await capture(["verify", "--json"], { verifyRunner: runner });
    expect(result.code).toBe(0);
    expect(result.err).toBe("");
    const parsed: unknown = JSON.parse(result.out);
    expect(parsed).toMatchObject({
      verdict: "passed",
      exitCode: 0,
      counts: {
        registered: 2,
        required: 2,
        passed: 1,
        exempted: 1,
        failed: 0,
        incompleteRequired: 0,
      },
    });
  });
});
