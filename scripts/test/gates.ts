import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("Expected a mapping");
  return value;
}

function commands(job: Record<string, unknown>) {
  if (!Array.isArray(job.steps)) throw new Error("Expected steps");
  return job.steps
    .map(record)
    .flatMap((step) => (typeof step.run === "string" ? [{ run: step.run.trim(), step }] : []));
}

// Stub one command's exit code at a time. A tolerated failure leaves the job green.
function exitCode(job: Record<string, unknown>, failures: Map<string, number>) {
  for (const { run, step } of commands(job)) {
    const code = failures.get(run) ?? 0;
    if (code && !step["continue-on-error"] && !job["continue-on-error"]) return code;
  }
  return 0;
}

export function checkGates(root: string) {
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  const workflow = (name: string) =>
    record(Bun.YAML.parse(read(".github/workflows/" + name + ".yml")));
  const jobs = record(workflow("ci").jobs);
  const gate = record(jobs.gate);
  const local = record(JSON.parse(read("gate.json")));
  const runs = commands(gate);
  for (const { step } of runs) expect(step["working-directory"]).toBeUndefined();
  expect(commands(local).map((s) => s.run)).toEqual(runs.map((s) => s.run));

  const auditFailure = new Map([
    ["bun run audit", 1],
    ["bun audit", 1],
  ]);
  const blocking = [gate, local];
  for (const job of blocking) {
    expect(exitCode(job, auditFailure)).toBe(0);
    for (const { run, step } of commands(job)) {
      // A tolerated or wrapped audit still does not belong in a gate.
      expect(run).not.toMatch(/\bbun\s+(?:run\s+)?audit\b/);
      if (run === "bun run test") expect(step.if).toBeUndefined();
    }
    expect(exitCode(job, new Map([["bun run test", 1]]))).toBe(1);
  }

  checkReport(workflow("audit"), auditFailure);
}

function checkReport(report: Record<string, unknown>, auditFailure: Map<string, number>) {
  expect(report.on).toEqual({ schedule: [{ cron: "37 5 * * *" }], workflow_dispatch: null });
  expect(report.permissions).toEqual({ contents: "read" });
  const audit = record(record(report.jobs).audit);
  expect(audit.if).toBe("github.ref == 'refs/heads/main'");
  for (const { step } of commands(audit)) expect(step.if).toBeUndefined();
  expect(commands(audit).map((s) => s.run)).toEqual([
    "bun install --frozen-lockfile",
    "bun run audit",
  ]);
  expect(commands(audit)[1]?.step.name).toBe("audit");
  expect(exitCode(audit, auditFailure)).toBe(1);
}
