import { buildVerifyReport } from "./model.ts";
import { renderVerifyHuman, renderVerifyJson, type VerifyRenderOptions } from "./render.ts";
import { CHECK_IDS, createUnconfiguredRunner, type VerifyRunner } from "./runner.ts";
import { VERIFY_SCOPE_BOUNDARY, type RegisteredCheck, type VerifyReport } from "./types.ts";
import { isRecord, validateRegisteredChecks } from "./validate.ts";

export type VerifyFormat = "human" | "json";

export interface VerifyCommandResult {
  readonly report: VerifyReport;
  readonly output: string;
  readonly exitCode: 0 | 1;
}

function buildFailedRunnerReport(
  checks: readonly RegisteredCheck[],
  releaseExemptions?: ReadonlySet<string>,
): VerifyReport {
  if (checks.length > 0 || releaseExemptions) {
    return buildVerifyReport(
      checks,
      checks.map((check) => ({
        id: check.id,
        status: "failed",
        reasonCode: "check_execution_error",
      })),
      releaseExemptions,
    );
  }
  return {
    schemaVersion: 1,
    verdict: "failed",
    exitCode: 1,
    counts: {
      registered: 0,
      required: 0,
      passed: 0,
      failed: 0,
      exempted: 0,
      unconfigured: 0,
      unsupported: 0,
      missing: 0,
      incompleteRequired: 0,
      unregistered: 0,
      duplicate: 0,
    },
    checks: [],
    scope: VERIFY_SCOPE_BOUNDARY,
  };
}

function readValidRegisteredChecks(runner: unknown): readonly RegisteredCheck[] | null {
  try {
    if (!isRecord(runner)) return null;
    return validateRegisteredChecks(runner.registeredChecks).checks;
  } catch {
    return null;
  }
}

export async function executeVerify(
  runner: VerifyRunner = createUnconfiguredRunner(),
  format: VerifyFormat = "human",
  renderOptions?: VerifyRenderOptions,
): Promise<VerifyCommandResult> {
  const registeredChecks = readValidRegisteredChecks(runner);
  let report: VerifyReport;

  if (registeredChecks === null) {
    report = buildFailedRunnerReport([]);
  } else {
    try {
      if (typeof runner.run !== "function") {
        report = buildFailedRunnerReport(registeredChecks);
      } else {
        const results = await runner.run();
        report = buildVerifyReport(registeredChecks, results);
      }
    } catch {
      report = buildFailedRunnerReport(registeredChecks);
    }
  }

  return render(report, format, renderOptions);
}

function render(
  report: VerifyReport,
  format: VerifyFormat,
  renderOptions?: VerifyRenderOptions,
): VerifyCommandResult {
  const output =
    format === "json"
      ? renderVerifyJson(report, renderOptions)
      : renderVerifyHuman(report, renderOptions);
  return { report, output, exitCode: report.exitCode };
}

export type CheckId = (typeof CHECK_IDS)[number];
export interface ReleaseVerifyOptions {
  readonly format?: VerifyFormat;
  readonly allowExemptions?: readonly CheckId[];
}

const canonical = new Set<string>(CHECK_IDS);
function requirePolicyRecord(options: unknown) {
  if (!isRecord(options)) throw new TypeError();
  const prototype: unknown = Object.getPrototypeOf(options);
  if (prototype !== Object.prototype && prototype !== null) throw new TypeError();
  if (Reflect.ownKeys(options).some((key) => key !== "format" && key !== "allowExemptions"))
    throw new TypeError();
}

function ownEntries<T extends object>(items: readonly T[]): T[] {
  const isArray: boolean = Array.isArray(items);
  if (!isArray) throw new TypeError();
  const entries: T[] = [];
  const length = items.length;
  for (let i = 0; i < length; i++) {
    if (!Object.hasOwn(items, i)) continue;
    const item: T | undefined = items[i];
    if (!isRecord(item)) throw new TypeError();
    // Keep getters visible to the same validators used by ordinary verification.
    entries.push(item);
  }
  return entries;
}

function readExemptions(options: ReleaseVerifyOptions) {
  const allowExemptions = Object.hasOwn(options, "allowExemptions") ? options.allowExemptions : [];
  if (!Array.isArray(allowExemptions)) throw new TypeError();
  const allowed = new Set<string>();
  const length = allowExemptions.length;
  for (let i = 0; i < length; i++) {
    if (!Object.hasOwn(allowExemptions, i)) throw new TypeError();
    const id: unknown = allowExemptions[i];
    if (typeof id !== "string" || !canonical.has(id) || allowed.has(id)) throw new TypeError();
    allowed.add(id);
  }
  return allowed;
}

export async function executeReleaseVerify(
  runner: VerifyRunner,
  options: ReleaseVerifyOptions = {},
): Promise<VerifyCommandResult> {
  let format: VerifyFormat = "human";
  let checks: readonly RegisteredCheck[] = [];
  let allowed = new Set<string>();
  try {
    const requested = Object.hasOwn(options, "format") ? options.format : undefined;
    if (requested !== undefined && requested !== "human" && requested !== "json")
      throw new TypeError();
    format = requested ?? "human";
    requirePolicyRecord(options);
    allowed = readExemptions(options);
    const registered = validateRegisteredChecks(ownEntries(runner.registeredChecks)).checks;
    if (registered.some((check) => !canonical.has(check.id))) throw new TypeError();
    checks = registered;
    const results = await runner.run();
    return render(buildVerifyReport(registered, ownEntries(results), allowed), format);
  } catch {
    return render(buildFailedRunnerReport(checks, allowed), format);
  }
}
