# `smokeslash verify` report model and integration boundary

`smokeslash verify` evaluates registered workspace-isolation checks and prints a
human-readable summary (default) or machine-readable JSON (`--json`).

## Exit codes

- `0`: `verdict === "passed"`. Every required check passed or was explicitly
  exempted, at least one registered check passed, no check failed, and no
  duplicate or unregistered check results were emitted.
- `1`: `verdict === "failed"` or `verdict === "incomplete"`. Any failed check,
  any missing/unconfigured/unsupported required check, empty check coverage, or
  unexpected runner error exits `1`.
- `2`: Usage error (invalid flags or arguments, `--broken` without `--example`,
  or an unknown `--broken` check ID).

## Runnable synthetic example

From the repository root, run from source with Bun:

```bash
bun run smokeslash verify
bun run smokeslash verify --example
bun run smokeslash verify --example --json
bun run smokeslash verify --example --broken queue-propagation
bun run smokeslash verify --example --broken baseline-report-comparison --json
```

Synopsis:

```bash
smokeslash verify --example [--broken <check-id>] [--json]
```

- `bun run smokeslash verify` (default, without `--example`) runs the unconfigured
  runner, reports all six required checks as `unconfigured`
  (`adapter_not_configured`), and exits `1` until real adapters are wired.
- `--example` runs all six required checks against in-memory synthetic fixtures
  and compares the five non-baseline check results against an independent fixed
  prior example baseline matching the reviewed healthy coverage counts (4
  declared tables, 15 role probes, 3 queue targets, 2 fake receipts, and 6
  cleanup inventory rows). Exits `0` when all six checks pass.
- `--broken <check-id>` (valid only with `--example`) injects a deliberate
  isolation failure for one check and exits `1`. Supported check IDs:
  `declared-tables-and-grants`, `role-scoped-reads-and-writes`,
  `queue-propagation`, `baseline-report-comparison`,
  `fake-receipt-inspection`, and `ownership-cleanup`.
- When `--broken <check-id>` targets one of the five non-baseline checks,
  `baseline-report-comparison` also fails (`baseline_mismatch`) because the
  current run no longer matches the passing prior baseline. Using
  `--broken baseline-report-comparison` fails only the baseline check against a
  prior baseline that expects an extra required check.
- Synthetic example mode uses in-memory fixtures only and makes no claim about
  any production system, live database, network, or downstream service. Output
  is explicitly distinguished in both formats:
  - Human output uses `smokeslash verify [synthetic example]: ...` and a
    `mode: synthetic-example (in-memory fixtures; not production...)` line.
  - JSON output includes `"mode": "synthetic-example"`, `"synthetic": true`,
    and `"brokenCheckId": "<check-id>" | null`.

## Safety guarantees

- **No arbitrary diagnostic strings**: check results only accept closed
  `VerifyReasonCode` enum tokens and non-negative safe integer counts
  (`checkedCount`, `violationCount`). Raw error messages, SQL rows, connection
  strings and credentials cannot enter stdout or JSON output.
- **No fabricated passes**: the default CLI runner reports all registered
  checks as `unconfigured` (`adapter_not_configured`) and exits `1` until real
  check adapters are configured and wired.
- **Explicit scope boundary**: reports always state that only registered checks
  were evaluated and that passing checks do not imply arbitrary network calls or
  downstream data are isolated.

## Integration boundary for subsequent real checks

Future slices plug real isolation checks in without changing the CLI report
model, renderers or exit-code rules:

1. Implement a `VerifyCheckAdapter` (`apps/cli/src/verify/runner.ts`) for each
   independently reproducible check:
   - `declared-tables-and-grants`
   - `role-scoped-reads-and-writes`
   - `queue-propagation`
   - `baseline-report-comparison`
   - `fake-receipt-inspection`
   - `ownership-cleanup`
2. Compose adapters with `createAdapterRunner(adapters)` to obtain a
   `VerifyRunner`. Thrown exceptions inside an adapter are caught and reported
   safely as `{ status: "failed", reasonCode: "check_execution_error" }`.
3. Pass the runner to `executeVerify(runner, format)` or
   `run(argv, io, { verifyRunner: runner })`.

A passing check must report a positive safe integer for `checkedCount`.
Role probes receive frozen requests without the expected decision. Both reads and writes need denial evidence across tenants and runs. Each denial needs a matching allowed control with the same actor, role, operation
and other scope fields. This prevents an unrelated permission denial from
counting as isolation evidence. The same smoke actor must be able to read its own workspace and be denied reads from both Live and UAT. A smoke writer must also be denied writes to UAT. A UAT reader must be denied Live reads. These minimum cases do not establish isolation for other directions, roles or operations.

Supply a nonempty content digest for every cleanup inventory row. Cover all
fields whose mutation should fail verification. The verifier snapshots values
before calling the after reader. Keeping references would let an in-place
update change both sides of the comparison and hide a live row mutation.
Only the supplied inventory and digest fields can be verified.

The synthetic example also checks that smoke writes to Live are denied.
This probe is optional in the evaluator because a broken policy could allow
a real write. Use disposable fixtures for write probes. Never target production.

## Use a host as a release gate

Import the verification library in a Bun script. Supply the host's own evidence readers and probes to the six adapter factories. Importing this entry point does not start the CLI.

```ts
import {
  createAdapterRunner, executeReleaseVerify, type VerifyCheckAdapter,
} from "@slashsuite/smokeslash/verify";

export async function verifyRelease(adapters: readonly VerifyCheckAdapter[]) {
  const result = await executeReleaseVerify(createAdapterRunner(adapters), { format: "json" });
  process.stdout.write(result.output);
  process.exitCode = result.exitCode;
}
```

The default output is human-readable. Release mode requires every ID in the frozen `CHECK_IDS` list, even when an adapter sets `required: false`. Release mode registers all six checks in the report, so `registered` is six even if a host supplies fewer adapters. Each missing registration or result appears as `missing` and always blocks. The report marks each disallowed exemption with `exemptionBlocked: true`. An exempted result counts toward `incompleteRequired` unless the host explicitly includes its ID in `allowExemptions` (default empty). Use only distinct canonical IDs. An exception applies only to an exempted result. Failures, unsupported or unconfigured checks, duplicate or unknown IDs, invalid policy and execution errors still block. At least one check must pass.

Use `executeVerify` for ordinary registered coverage. The standalone command has no host readers and the synthetic example exercises fixtures only. Hosts control the evidence, so a passing report establishes only what those readers actually checked.

## Offline deployment verification

Keep the service health probe separate. A successful probe cannot verify a deployment.
In a trusted Bun worker, map a successful deployment notification (including manual
deploys) to a stable deployment ID, canonical service origin and immutable revision.
Read the expected target independently from trusted release metadata. Never run
a spec, executable or command supplied by the event.

```ts
import {
  createBombadilAdapter, verifyDeployment, type Deployment, type DeploymentHost,
} from "@slashsuite/smokeslash/verify";

export async function afterSuccess(
  deployment: Deployment,
  host: Omit<DeploymentHost, "explore">,
  executable: string,
  spec: string,
) {
  const result = await verifyDeployment({ ...deployment, status: "success" }, {
    ...host,
    explore: createBombadilAdapter(executable, spec),
  });
  process.stdout.write(JSON.stringify(result) + "\n");
  process.exitCode = result.exitCode;
}
```

Supply a plain object of callbacks. The hook accepts only offline HTTP origins on
127.0.0.1 with an explicit port. Use an isolated worker with egress denied and
a disposable service per browser run. Keep credentials inside server-side
session storage. Bind the listener to one run and check that binding at the service
on every request. Loopback and Bombadil navigation limits alone cannot isolate
untrusted local clients or block all network traffic. Use only synthetic page
content, URLs and spec inputs. The browser sees no credential, even in a trace.
The adapter checks the executable version, runs for ten seconds without a shell,
discards child output and removes its private trace directory on return. Destroy
the worker after a crash. Pin the trusted binary and Chromium in the worker image.

### Host obligations

1. Authenticate the event. Atomically insert a durable unique claim keyed by
   deployment ID across workers, retries and manual triggers. Never use a job ID.
   Keep claims after cleanup. A duplicate neither starts work nor proves a pass.
   Correlate the original result in the claim store.
2. Provision an empty smoke workspace and synthetic session for exactly the
   supplied run, deployment, origin and revision. Enforce the five-minute expiry
   at the service and schedule deletion at provision time, even if the worker
   disappears. Never reuse a UAT workspace. Read fresh guard state from the
   service. Check isolation, revocation, deployed revision, fake availability
   and capture-only routing atomically with each effect, including queued work.
3. Run the deterministic journey, awaiting `guard(run, "journey")` before each write. Use the exact supplied run object with `guard(run, "bombadil")` during exploration and `guard(run, "cleanup")` before removal.
   For browser exploration wrap the adapter to install that guard on each request
   if needed, as in [the local test](test/bombadil.test.ts). Stop on any failure.
   Drain requests and queued work before reading evidence. A clean process exit
   alone supplies no action or property coverage.
4. Collect independent, run-bound evidence. Count completed scenario actions and
   evaluated properties, compare reports against uncontaminated UAT and live
   baselines, and reconcile each expected capture by owner, destination and
   content. Count missing, duplicate, foreign and real deliveries as failures.
   Supply all six required adapters. The first five inspect the intact fixture.
   Snapshot ownership before cleanup, delete only rows matching the complete
   owner, then have the ownership adapter compare the remaining inventory.
5. On failure revoke access and retain restricted synthetic evidence only until
   the supplied deadline (24 hours after session expiry). A separate sweeper
   removes abandoned workspaces and expired evidence. Keep the original expiry
   if retention fails. Never log raw requests, sessions, traces or callback errors.
   Route the phase, counts and verdict to operational telemetry only. Exclude
   smoke traffic from business analytics.

Use the outer verdict. Only `verified` exits 0. A diagnostic report may cover
only the checks reached before failure. Unverified, duplicate and ignored events
exit 1. The bin keeps its existing usage exit 2. There is no rollback, automatic
feature enablement or global mode change. Hosted use requires separate explicit
authorisation. Keep post-go-live runs disabled until the consuming service proves
concurrent isolation with its real storage, reports and delivery paths.

### Offline CI example

On a prepared runner with Bun, Node 24, Chromium and a trusted Bombadil 0.8.1
executable, set `SMOKESLASH_BOMBADIL` to its absolute path. The example uses
[synthetic minerals](test/minerals.ts) and a [browser spec](test/minerals.txt).
The fixture's in-memory claims and simulated check adapters are test doubles.

```yaml
- name: Verify the local smoke fixture
  run: |
    test -x "${SMOKESLASH_BOMBADIL:?set the pinned executable path}"
    bun install --frozen-lockfile
    bunx moon run cli:test -- deploy.test.ts bombadil.test.ts owner.test.ts
```

Without the variable the normal suite skips the external browser cases. This
example installs no deployment trigger.
