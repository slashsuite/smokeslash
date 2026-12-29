import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { expect, test } from "vitest";

import { fixture, path, root } from "./release-fixture.ts";

test("Nx filters the archive, bumps zero-major releases and resolves the next tag over the private manifest", () => {
  const output = fixture(`
    writeFileSync("bun.lock", '{"lockfileVersion":2,"workspaces":{"apps/web":{"name":"web"}},"packages":{}}');
    commit("feat(web)!: unrelated","apps/web/src/route.ts");
    commit("feat(api): unrelated","domains/greetings/api/src/index.ts");
    commit("fix(ui): unrelated","domains/greetings/ui/src/index.tsx");
    commit("feat(app): unrelated","apps/workspace-example/index.ts");
    assert.equal(await changes(initial,commit("docs(cli): examples","apps/cli/README.md")),undefined);
    commit("feat(workspaces): menu","domains/workspaces/ui/src/index.tsx");
    const first = await changes(initial,commit("ci(release): ship backlog",".github/workflows/release.yml"));
    assert.equal(first.version,"0.1.1");
    const notes = await first.prepare(true);
    assert.match(notes,/menu/);
    assert.doesNotMatch(notes,/unrelated|bootstrap/);
    assert.equal(git("tag"),"");
    assert.equal(git("status","--porcelain"),"");
    let base = {sha:git("rev-parse","HEAD"),version:first.version};
    for (const [subject,file,expected] of [
      ["fix(cli): patch",undefined,"0.1.2"],
      ["perf(capture): faster","domains/capture/api/src/index.ts","0.1.3"],
      ["fix(shared): compiler","NOTICE","0.1.4"],
      ["feat(engine)!: break","domains/greetings/engine/src/index.ts","0.2.0"],
    ]) {
      git("tag","v"+base.version);
      const sha = commit(subject,file);
      const next = await changes(base,sha);
      assert.equal(next.version,expected);
      base = {version:expected,sha};
    }
    const last = await changes({version:"0.1.4",sha:git("rev-parse","v0.1.4")},base.sha);
    await last.prepare(true);
  `);
  expect(output).toContain("0.2.0");
}, 30000);

test("publish once, recover a missing tag or release on the shipped SHA, then skip duplicates", () => {
  const output = fixture(`
    const sha = commit("feat(workspaces): session","domains/workspaces/engine/src/index.ts");
    const result = await publish(sha,io);
    assert.equal(result.tag,"v0.1.1");
    assert.equal(writes,1);
    assert.equal(JSON.parse(readFileSync("apps/cli/package.json")).version,"0.1.1");
    assert.match(readFileSync("bun.lock","utf8"),/0.1.1/);
    git("restore","apps/cli/package.json");
    const next = commit("fix(cli): later");
    const {repair} = await inspect(io);
    assert.deepEqual(repair,result);
    await assert.rejects(publish(next,io),/Reconcile/);
    tags.set("0.1.1",sha);
    git("tag","v0.1.1",sha);
    assert.equal((await inspect(io)).repair.createTag,false);
    released = true;
    assert.equal(await publish(sha,io),undefined);
    assert.equal(writes,1);
    const second = await publish(next,io);
    assert.equal(second.tag,"v0.1.2");
    assert.doesNotMatch(second.notes,/session/);
    assert.equal(writes,2);
  `);
  expect(output).toContain("0.1.2");
}, 30000);

test("a stale push, a failed pack or different tested bytes cannot publish", () => {
  expect(
    fixture(`
    const sha = commit("fix(cli): patch");
    let calls = 0;
    io.current = async () => ++calls === 1;
    assert.equal(await publish(sha,io),undefined);
    assert.equal(calls,2);
    assert.equal(await publish(sha,io),undefined);
    io.current = async () => true;
    git("restore","apps/cli/package.json");
    io.archive = () => {throw Error("failed pack")};
    await assert.rejects(publish(sha,io),/failed pack/);
    git("restore","apps/cli/package.json");
    io.archive = () => ({path:"package.json",bytes});
    await assert.rejects(publish(sha,io),/archive changed/);
    assert.equal(writes,0);
    process.stdout.write("skipped");
  `),
  ).toContain("skipped");
}, 30000);

test("reject unexpected registry state, unverifiable recovery and tag conflicts", () => {
  expect(
    fixture(`
    const sha = commit("fix(cli): patch");
    await publish(sha,io);
    io.published = async () => { throw Error("unverified provenance") };
    await assert.rejects(inspect(io),/unverified provenance/);
    io.published = async () => delivered;
    tags.set("0.1.1",initial.sha);
    await assert.rejects(inspect(io),/Tag conflicts/);
    tags.clear();
    delete data.versions["0.1.1"];
    ship("0.9.0",sha);
    await assert.rejects(inspect(io),/Unexpected published version/);
    data["dist-tags"].latest = "0.1.0";
    await assert.rejects(inspect(io),/Unexpected npm latest/);
    data.versions["0.1.0"].dist.integrity = "changed";
    await assert.rejects(inspect(io),/changed/);
    assert.equal(writes,1);
    process.stdout.write("refused");
  `),
  ).toContain("refused");
}, 30000);

test("SLSA binds package, bytes, workflow, branch and source commit", () => {
  expect(
    fixture(`
    const repository = "https://github.com/slashsuite/smokeslash";
    const workflow = {repository,ref:"refs/heads/main",path:".github/workflows/release.yml"};
    const sha = initial.sha;
    const source = {uri:"git+"+repository+"@refs/heads/main",digest:{gitCommit:sha}};
    const buildDefinition = {externalParameters:{workflow},resolvedDependencies:[source]};
    const name = "pkg:npm/%40slashsuite/smokeslash@0.1.1";
    const digest = {sha512:createHash("sha512").update(bytes).digest("hex")};
    const payload = {_type:"https://in-toto.io/Statement/v1",predicateType:"https://slsa.dev/provenance/v1",
      subject:[{name,digest}],predicate:{buildDefinition}};
    assert.equal(provenance(payload,"0.1.1",bytes),sha);
    assert.throws(() => provenance(payload,"0.1.2",bytes));
    assert.throws(() => provenance(payload,"0.1.1",Buffer.from("wrong")));
    workflow.path = ".github/workflows/other.yml";
    assert.throws(() => provenance(payload,"0.1.1",bytes));
    process.stdout.write("bound");
  `),
  ).toContain("bound");
});

function workflow(name: string) {
  const step = z.looseObject({
    name: z.string().optional(),
    run: z.string().optional(),
    if: z.string().optional(),
    env: z.record(z.string(), z.unknown()).optional(),
  });
  const job = z.looseObject({ if: z.string().optional(), steps: z.array(step).default([]) });
  const document = Bun.YAML.parse(
    fs.readFileSync(join(root, ".github/workflows", name + ".yml"), "utf8"),
  );
  return z
    .object({
      on: z.looseObject({ workflow_call: z.looseObject({ inputs: z.unknown() }).optional() }),
      concurrency: z.unknown(),
      jobs: z.record(z.string(), job),
    })
    .parse(document);
}
test("only a serialized main push with a successful gate can publish", () => {
  const release = workflow("release");
  expect(release.on).toEqual({ push: { branches: ["main"] } });
  expect(release.concurrency).toEqual({
    group: "smokeslash-npm",
    queue: "max",
    "cancel-in-progress": false,
  });
  expect(release.jobs.gate).toEqual({
    uses: "./.github/workflows/ci.yml",
    steps: [],
    with: { release: true },
    secrets: { MOON_CACHE_READ_TOKEN: "${{ secrets.MOON_CACHE_READ_TOKEN }}" },
  });
  expect(release.jobs.inspect?.needs).toBe("gate");
  const job = release.jobs.publish!;
  expect(job.needs).toEqual(["gate", "inspect", "repair"]);
  expect(job.if?.trim()).toBe(
    "!cancelled() && needs.gate.result == 'success' && needs.inspect.result == 'success' && needs.inspect.outputs.current == 'true' && (needs.repair.result == 'success' || needs.repair.result == 'skipped')",
  );
  expect(job.environment).toBe("npm");
  expect(job.permissions).toEqual({ contents: "read", "id-token": "write" });
});

test("the called gate reads the cache and standalone CI alone writes and uploads", () => {
  const ci = workflow("ci");
  expect(ci.on.workflow_call?.inputs).toEqual({ release: { type: "boolean", required: true } });
  for (const job of [ci.jobs.gate!, ci.jobs.apps!]) {
    expect(job.environment).toBe(
      "${{ !inputs.release && github.event_name == 'push' && github.ref == 'refs/heads/main' && 'moon-cache-write' || '' }}",
    );
    const tokens = job.steps.map((s) => s.env?.MOON_REMOTE_TOKEN).filter(Boolean);
    expect(tokens.length).toBeGreaterThan(0);
    expect(new Set(tokens)).toEqual(
      new Set([
        "${{ !inputs.release && github.event_name == 'push' && secrets.MOON_CACHE_WRITE_TOKEN || secrets.MOON_CACHE_READ_TOKEN }}",
      ]),
    );
  }
  expect(ci.jobs.apps?.steps.find((step) => step.name === "PixelSlash upload")?.if).toBe(
    "${{ !inputs.release && (github.event_name == 'pull_request' || (github.event_name == 'push' && github.ref == 'refs/heads/main')) }}",
  );
});

test("record only on the verified SHA, without moving a tag on conflict or denial", () => {
  const jobs = workflow("release").jobs;
  const command = jobs.record!.steps[0]!.run!;
  expect(jobs.repair!.steps).toEqual(jobs.record!.steps);
  function record(mode: string, createTag = true) {
    const mock = `
      gh() {
        case "$*" in
          "api --method POST "*) echo create; test "$MODE" != deny ;;
          "api repos/"*) if test "$MODE" = conflict; then echo other; else echo commit; fi ;;
          "release create v0.1.1 "*) cat ;;
          *) exit 2 ;;
        esac
      }
    `;
    return spawnSync("bash", ["-eo", "pipefail", "-c", mock + command], {
      encoding: "utf8",
      env: {
        PATH: path,
        MODE: mode,
        GITHUB_REPOSITORY: "local/fixture",
        RELEASE: JSON.stringify({ tag: "v0.1.1", sha: "commit", notes: "tested", createTag }),
      },
    });
  }
  expect(record("ok").stdout).toBe("create\ntested\n");
  expect(record("ok", false).stdout).toBe("tested\n");
  expect(record("deny").status).toBe(1);
  expect(record("conflict", false).status).toBe(1);
});
