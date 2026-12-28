import type { Decision } from "@slashsuite/smokeslash-capture";
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function googleError(code: number, status: string, reason: string, message: string) {
  return {
    status: code,
    body: { error: { code, message, errors: [{ message, domain: "global", reason }], status } },
  };
}

export function reject(
  code: number,
  status: string,
  reason: string,
  message: string,
): Extract<Decision, { accepted: false }> {
  return {
    accepted: false,
    reason: message,
    response: googleError(code, status, reason, message),
  };
}
