import type { VerifyCheckEntry, VerifyCounts, VerifyReport } from "./types.ts";

const SCOPE_LINE =
  "scope: only registered checks were evaluated; passing checks do not imply arbitrary network or downstream data isolation.";

export interface VerifyRenderOptions {
  readonly syntheticExample?: boolean | undefined;
  readonly brokenCheckId?: string | undefined;
}

function formatCountsLine(counts: VerifyCounts): string {
  const parts = [
    `registered=${counts.registered}`,
    `required=${counts.required}`,
    `passed=${counts.passed}`,
    `failed=${counts.failed}`,
    `exempted=${counts.exempted}`,
    `unconfigured=${counts.unconfigured}`,
    `unsupported=${counts.unsupported}`,
    `missing=${counts.missing}`,
    `incomplete_required=${counts.incompleteRequired}`,
  ];
  if (counts.unregistered > 0) parts.push(`unregistered=${counts.unregistered}`);
  if (counts.duplicate > 0) parts.push(`duplicate=${counts.duplicate}`);
  return `counts: ${parts.join(" ")}`;
}

function formatCheckLine(entry: VerifyCheckEntry): string {
  const requirement = entry.required ? "required" : "optional";
  const details: string[] = [];
  if (entry.exemptionBlocked) details.push("exemption blocked");
  if (entry.reasonCode !== null) details.push(`reason=${entry.reasonCode}`);
  if (entry.checkedCount > 0) details.push(`checked=${entry.checkedCount}`);
  if (entry.violationCount > 0) details.push(`violations=${entry.violationCount}`);
  const suffix = details.length > 0 ? ` (${details.join(", ")})` : "";
  return `  - ${entry.id} [${requirement}] ${entry.status}${suffix}`;
}

function formatSyntheticModeLine(brokenCheckId: string | undefined): string {
  if (brokenCheckId !== undefined) {
    return `mode: synthetic-example (in-memory fixtures; not production; broken=${brokenCheckId})`;
  }
  return "mode: synthetic-example (in-memory fixtures; not production)";
}

export function renderVerifyHuman(report: VerifyReport, options?: VerifyRenderOptions): string {
  const isExample = options?.syntheticExample === true;
  const header = isExample
    ? `smokeslash verify [synthetic example]: ${report.verdict.toUpperCase()} (exit ${report.exitCode})`
    : `smokeslash verify: ${report.verdict.toUpperCase()} (exit ${report.exitCode})`;
  const lines = [header];
  if (isExample) {
    lines.push(formatSyntheticModeLine(options.brokenCheckId));
  }
  lines.push(formatCountsLine(report.counts), "checks:");

  if (report.checks.length === 0) {
    lines.push(
      report.verdict === "failed"
        ? "  (none - verification runner failed)"
        : "  (none - empty coverage cannot pass)",
    );
  } else {
    for (const entry of report.checks) {
      lines.push(formatCheckLine(entry));
    }
  }

  lines.push(SCOPE_LINE);
  return `${lines.join("\n")}\n`;
}

export function renderVerifyJson(report: VerifyReport, options?: VerifyRenderOptions): string {
  if (options?.syntheticExample === true) {
    return `${JSON.stringify(
      {
        ...report,
        mode: "synthetic-example",
        synthetic: true,
        brokenCheckId: options.brokenCheckId ?? null,
      },
      null,
      2,
    )}\n`;
  }
  return `${JSON.stringify(report, null, 2)}\n`;
}
