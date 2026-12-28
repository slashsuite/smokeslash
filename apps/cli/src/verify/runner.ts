import { BASELINE_COMPARISON_CHECK_ID } from "./baseline.ts";
import { OWNERSHIP_CLEANUP_CHECK_ID } from "./cleanup.ts";
import { DECLARED_TABLES_AND_GRANTS_CHECK_ID } from "./grants.ts";
import { QUEUE_PROPAGATION_CHECK_ID } from "./queue.ts";
import { FAKE_RECEIPT_INSPECTION_CHECK_ID } from "./receipts.ts";
import { ROLE_SCOPED_READS_AND_WRITES_CHECK_ID } from "./roles.ts";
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

export const CHECK_IDS = Object.freeze([
  DECLARED_TABLES_AND_GRANTS_CHECK_ID,
  ROLE_SCOPED_READS_AND_WRITES_CHECK_ID,
  QUEUE_PROPAGATION_CHECK_ID,
  BASELINE_COMPARISON_CHECK_ID,
  FAKE_RECEIPT_INSPECTION_CHECK_ID,
  OWNERSHIP_CLEANUP_CHECK_ID,
] as const);

const DEFAULT_REGISTERED_CHECKS = CHECK_IDS.map((id) => ({ id, required: true }));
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
  try {
    const length = adapters.length;
    for (let i = 0; i < length; i++) {
      if (!Object.hasOwn(adapters, i)) throw new TypeError();
      const adapter = adapters[i];
      if (!adapter) throw new TypeError();
      const { id, required } = adapter.check;
      registeredChecks.push({ id, required });
      entries.push({ adapter, id });
    }
  } catch {
    return {
      registeredChecks: [],
      run: () => Promise.reject(new TypeError("Invalid check adapter")),
    };
  }
  return {
    registeredChecks,
    run: () => Promise.all(entries.map(({ adapter, id }) => runAdapterSafely(adapter, id))),
  };
}
