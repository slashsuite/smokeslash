import { expect, test } from "vitest";
import { fixture } from "./release-fixture.ts";

const setup = String.raw`
const sha = commit("fix(cli): patch");
const version = "0.1.1";
const registry = "https://registry.npmjs.org";
const metadata = registry + "/@slashsuite%2fsmokeslash";
const tarball = registry + "/@slashsuite/smokeslash/-/smokeslash-" + version + ".tgz";
const provenanceUrl = registry + "/-/npm/v1/attestations/@slashsuite%2fsmokeslash@" + version;
const predicateType = "https://slsa.dev/provenance/v1";
const integrity = sri(bytes);
const entry = {name:"@slashsuite/smokeslash",version,dist:{integrity,tarball}};
const previous = structuredClone(data);
Object.assign(previous.versions["0.1.0"], {name:entry.name, version:"0.1.0"});
previous.versions["0.1.0"].dist.tarball = tarball.replace(version, "0.1.0");
const next = {"dist-tags":{latest:version},versions:{...previous.versions,[version]:entry}};
const repository = "https://github.com/slashsuite/smokeslash";
const ref = "refs/heads/main";
const workflow = {repository,ref,path:".github/workflows/release.yml"};
const source = {uri:"git+"+repository+"@"+ref,digest:{gitCommit:sha}};
const payload = {
  _type:"https://in-toto.io/Statement/v1",predicateType,
  subject:[{name:"pkg:npm/%40slashsuite/smokeslash@"+version,
    digest:{sha512:createHash("sha512").update(bytes).digest("hex")}}],
  predicate:{buildDefinition:{externalParameters:{workflow},resolvedDependencies:[source]}},
};
function attestation() {
  return {predicateType,bundle:{
    mediaType:"application/vnd.dev.sigstore.bundle.v0.3+json",
    verificationMaterial:{certificate:{rawBytes:"dGVzdA=="}},
    dsseEnvelope:{payloadType:"application/vnd.in-toto+json",
      payload:Buffer.from(JSON.stringify(payload)).toString("base64"),
      signatures:[{sig:"dGVzdA=="}]},
  }};
}
let elapsed = 0;
let expiry;
let recovering = false;
const calls = [];
const sleeps = [];
const time = {
  now: () => elapsed,
  sleep: async (ms) => {sleeps.push(ms); elapsed += ms},
  timeout(ms) {
    assert.equal(ms,300000-elapsed);
    const controller = new AbortController();
    expiry = () => {elapsed += ms; controller.abort()};
    return controller.signal;
  },
};
let cancelled = 0;
const missing = () => new Response(new ReadableStream({cancel:() => {cancelled++}}),{status:404});
let packument = () => Response.json(next);
let archiveResponse = () => new Response(bytes);
let attestationResponse = () => Response.json({attestations:[attestation()]});
globalThis.fixtureVerify = (_, policy) => {
  assert.deepEqual(policy, {
    certificateIssuer:"https://token.actions.githubusercontent.com",
    certificateIdentityURI:"^https://github\\.com/slashsuite/smokeslash/\\.github/workflows/release\\.yml@refs/heads/main$",
    certificateOIDs:{"1.3.6.1.4.1.57264.1.2":"push","1.3.6.1.4.1.57264.1.3":sha},
  });
};
globalThis.fetch = async (url, {signal}) => {
  if (!writes) {
    assert.equal(url,metadata);
    assert.equal(signal,null);
    return Response.json(previous);
  }
  calls.push(url);
  assert.equal(!!signal,!recovering);
  if (url === metadata) return packument(signal);
  if (url === tarball) return archiveResponse(signal);
  if (url === provenanceUrl) return attestationResponse(signal);
  throw Error("Unexpected network access: " + url);
};
io.registry = readRegistry;
io.published = published;
let prepared = 0;
io.prepareVerifier = (sha) => {
  assert.equal(writes,0);
  prepared++;
  return prepareVerifier(sha);
};
`;

function propagation(body: string) {
  return fixture(
    setup +
      body +
      `
    assert.equal(writes,1);
    assert.equal(prepared,1);
    process.stdout.write("verified one publish");
  `,
  );
}

test("publish once while latest lags visible version metadata past 25 seconds", () => {
  expect(
    propagation(`
    packument = () => Response.json(elapsed < 30000
      ? {...next,"dist-tags":previous["dist-tags"]} : next);
    assert.equal((await publish(sha,io,time)).tag,"v"+version);
    assert.equal(elapsed,30000);
  `),
  ).toContain("verified one publish");
}, 30000);

test("wait for each part of publication as registry endpoints converge at different times", () => {
  expect(
    propagation(`
    packument = () => {
      if (elapsed === 0) return missing();
      if (elapsed < 10000) return Response.json(previous);
      return Response.json(elapsed < 30000 ? {...next,"dist-tags":previous["dist-tags"]} : next);
    };
    archiveResponse = () => elapsed < 35000 ? missing() : new Response(bytes);
    attestationResponse = () => {
      if (elapsed < 40000) return missing();
      if (elapsed < 45000) return Response.json({attestations:[
        {...attestation(),predicateType:"https://example.org/other-predicate"},
      ]});
      return Response.json({attestations:[attestation()]});
    };
    assert.equal((await publish(sha,io,time)).sha,sha);
    assert.equal(elapsed,45000);
    assert.equal(calls.filter((url) => url === tarball).length,8);
    assert.equal(calls.filter((url) => url === provenanceUrl).length,3);
    assert.equal(cancelled,7);
  `),
  ).toContain("verified one publish");
}, 30000);

test("accept complete publication immediately and tolerate latest arriving before metadata", () => {
  expect(
    propagation(`
    const result = await publish(sha,io,time);
    assert.equal(result.tag,"v"+version);
    assert.equal(elapsed,0);
    assert.deepEqual(calls,[metadata,tarball,provenanceUrl]);
  `),
  ).toContain("verified one publish");
  expect(
    propagation(`
    packument = () => Response.json(elapsed === 0 ? {...next, versions:previous.versions} : next);
    assert.equal((await publish(sha,io,time)).tag,"v"+version);
    assert.equal(elapsed,5000);
    assert.deepEqual(calls,[metadata,metadata,tarball,provenanceUrl]);
  `),
  ).toContain("verified one publish");
}, 30000);

test.each([
  ["third latest", 'next["dist-tags"].latest = "0.1.2"', /Unexpected npm latest/, 1],
  [
    "extra version",
    'next.versions["0.1.2"] = {...entry,version:"0.1.2"}',
    /Unexpected npm version/,
    1,
  ],
  [
    "changed history",
    'next.versions["0.1.0"] = {...entry,version:"0.1.0"}',
    /Conflicting npm metadata/,
    1,
  ],
  ["missing history", 'delete next.versions["0.1.0"]', /Conflicting npm metadata/, 1],
  ["incorrect version metadata", 'entry.version = "0.1.2"', /Conflicting npm version metadata/, 1],
  [
    "wrong URL",
    'entry.dist.tarball = "https://example.org/other.tgz"',
    /Conflicting npm tarball URL/,
    1,
  ],
  [
    "wrong integrity",
    'entry.dist.integrity = sri(Buffer.from("different"))',
    /Conflicting npm archive integrity/,
    1,
  ],
  [
    "wrong download",
    'archiveResponse = () => new Response("different")',
    /Registry archive integrity mismatch/,
    2,
  ],
  ["HTTP error", "archiveResponse = () => new Response(null,{status:500})", /500/, 2],
  ["invalid metadata", 'packument = () => new Response("{")', /SyntaxError/, 1],
  [
    "invalid attestation",
    "attestationResponse = () => Response.json({attestations:42})",
    /Invalid input: expected array/,
    3,
  ],
  ["wrong SLSA digest", 'payload.subject[0].digest.sha512 = "wrong"', /sha512/, 3],
  ["wrong workflow", 'workflow.path = ".github/workflows/other.yml"', /other\.yml|release\.yml/, 3],
  [
    "wrong source commit",
    "source.digest.gitCommit = initial.sha",
    /Conflicting npm provenance source commit/,
    3,
  ],
  [
    "bad signature",
    'globalThis.fixtureVerify = () => {throw Error("Invalid signature")}',
    /Invalid signature/,
    3,
  ],
])(
  "reject %s before any retry",
  (_, change, error, reads) => {
    expect(
      propagation(`
    next["dist-tags"].latest = previous["dist-tags"].latest;
    ${change};
    await assert.rejects(publish(sha,io,time),${error});
    assert.equal(calls.length,${reads});
    assert.deepEqual(sleeps,[]);
  `),
    ).toContain("verified one publish");
  },
  30000,
);

test("time out on stale latest, then inspect and repair the same publication", () => {
  expect(
    propagation(`
    packument = () => Response.json(elapsed < 300000
      ? {...next,"dist-tags":previous["dist-tags"]} : next);
    await assert.rejects(publish(sha,io,time),/timed out at npm latest.*Rerun the Release workflow/);
    assert.equal(elapsed,300000);
    assert.equal(sleeps.length,60);
    git("restore","apps/cli/package.json");
    recovering = true;
    const {base,repair} = await inspect(io);
    assert.deepEqual(base,{version,sha});
    assert.equal(repair.tag,"v"+version);
    assert.equal(repair.sha,sha);
    assert.equal(repair.createTag,true);
    assert.match(repair.notes,/patch/);
    await assert.rejects(publish(sha,io,time),/Reconcile the previous release/);
  `),
  ).toContain("verified one publish");
}, 30000);

test("a stalled response body gets only the remaining publication budget", () => {
  expect(
    propagation(`
    archiveResponse = (signal) => {
      if (elapsed < 295000) return missing();
      return {
        ok:true,
        arrayBuffer: () => new Promise((_,reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {once:true});
          expiry();
        }),
      };
    };
    await assert.rejects(publish(sha,io,time),/timed out at registry archive.*Rerun the Release workflow/);
    assert.equal(elapsed,300000);
    assert.equal(calls.at(-1),tarball);
  `),
  ).toContain("verified one publish");
}, 30000);

test("unavailable signature trust material prevents publishing", () => {
  expect(
    fixture(
      setup +
        `
      io.prepareVerifier = async () => {throw Error("Sigstore trust unavailable")};
      await assert.rejects(publish(sha,io,time),/Sigstore trust unavailable/);
      assert.equal(writes,0);
      assert.deepEqual(sleeps,[]);
      process.stdout.write("publish skipped");
    `,
    ),
  ).toContain("publish skipped");
}, 30000);
