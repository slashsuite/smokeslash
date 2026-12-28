import type { RegisteredCheck, VerifyCheckResult } from "./types.ts";
import { normalizeCheckResult } from "./validate.ts";

export interface VerifyCheckAdapter {
  readonly check: RegisteredCheck;
  run(): Promise<VerifyCheckResult> | VerifyCheckResult;
}

export interface VerifyRunner {
  readonly registeredChecks: readonly RegisteredCheck[];
  run(): Promise<readonly VerifyCheckResult[]> | readonly VerifyCheckResult[];
}

const DEFAULT_REGISTERED_CHECKS: readonly RegisteredCheck[] = [
  { id: "declared-tables-and-grants", required: true },
  { id: "role-scoped-reads-and-writes", required: true },
  { id: "queue-propagation", required: true },
  { id: "baseline-report-comparison", required: true },
  { id: "fake-receipt-inspection", required: true },
  { id: "ownership-cleanup", required: true },
];

export function createUnconfiguredRunner(
  checks: readonly RegisteredCheck[] = DEFAULT_REGISTERED_CHECKS,
): VerifyRunner {
  return {
    registeredChecks: checks,
    run: () =>
      checks.map((check) => ({
        id: check.id,
        status: "unconfigured",
        reasonCode: "adapter_not_configured",
      })),
  };
}

function readAdapterCheck(adapter: VerifyCheckAdapter): RegisteredCheck | null {
  try {
    if (typeof adapter !== "object" || adapter === null) return null;
    return adapter.check;
  } catch {
    return null;
  }
}

async function runAdapterSafely(
  adapter: VerifyCheckAdapter,
  expectedId: string,
): Promise<VerifyCheckResult> {
  try {
    const raw: unknown = await adapter.run();
    return normalizeCheckResult(expectedId, raw);
  } catch {
    return {
      id: expectedId,
      status: "failed",
      reasonCode: "check_execution_error",
    };
  }
}

function isAdapterArray(value: unknown): boolean {
  return Array.isArray(value);
}

export function createAdapterRunner(adapters: readonly VerifyCheckAdapter[]): VerifyRunner {
  if (!isAdapterArray(adapters)) {
    return {
      registeredChecks: [],
      run: () => Promise.reject(new TypeError("Invalid check adapters")),
    };
  }
  const registeredChecks: RegisteredCheck[] = [];
  const entries: { adapter: VerifyCheckAdapter; id: string }[] = [];
  for (const adapter of adapters) {
    const check = readAdapterCheck(adapter);
    if (check === null || typeof check !== "object" || typeof check.id !== "string") {
      return {
        registeredChecks: [],
        run: () => Promise.reject(new TypeError("Invalid check adapter")),
      };
    }
    registeredChecks.push(check);
    entries.push({ adapter, id: check.id });
  }
  return {
    registeredChecks,
    run: () => Promise.all(entries.map(({ adapter, id }) => runAdapterSafely(adapter, id))),
  };
}
