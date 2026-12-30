import type { Capture, CaptureService, Message } from "@slashsuite/smokeslash-capture";
import type { Context } from "@slashsuite/smokeslash-workspaces";
import { z } from "zod";

const filters = z.partialRecord(
  z.enum(["provider", "operation", "requestId", "idempotencyKey"]),
  z.string().max(256),
);
const index = z.int().nonnegative();
const markerLimit = 100;
const revision = z.uuid();
const query = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list"), filters, version: revision.optional() }),
  z.strictObject({ action: z.literal("reveal"), version: revision, id: z.uuid(), index }),
]);

const token = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/);
const time = index.max(8640000000000000);
const record = z.strictObject({
  id: z.uuid(),
  provider: token,
  operation: token,
  at: time,
  attempt: z.int().positive(),
  outcome: z.enum(["accepted", "duplicate", "refused", "timeout"]),
  recipients: index,
  attachments: index,
  markers: z.array(index).max(markerLimit),
});
export const listing = z.strictObject({
  workspace: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9 _-]{0,63}$/),
  version: revision,
  remainingMs: z.int().positive(),
  records: z.array(record),
});
export const original = z.strictObject({ value: z.string().min(1).max(4096) });
export type Query = z.infer<typeof query>;
export type Listing = z.infer<typeof listing>;

function markers(message?: Message) {
  const found = new Set<number>();
  function scan(value: string) {
    for (const match of value.matchAll(/\[link:(0|[1-9]\d{0,15})\]/g)) {
      const n = Number(match[1]);
      if (Number.isSafeInteger(n)) found.add(n);
      // Engine indices start at zero. Earlier literal markers can have any index.
      if (found.size > markerLimit) found.delete(Math.max(...found));
    }
  }
  if (!message) return [];
  message.recipients.forEach(scan);
  scan(message.content);
  if (message.template) {
    scan(message.template.name);
    scan(message.template.language);
    message.template.variables.forEach(scan);
  }
  for (const file of message.attachments) {
    scan(file.name);
    scan(file.mediaType);
    scan(file.sha256);
  }
  if (message.resource) scan(message.resource);
  return [...found].toSorted((a, b) => a - b);
}

function project(row: Capture) {
  return {
    id: row.id,
    provider: token.safeParse(row.provider).data ?? "hidden",
    operation: token.safeParse(row.operation).data ?? "hidden",
    at: row.at,
    attempt: row.attempt,
    outcome: row.outcome,
    recipients: row.message?.recipients.length ?? 0,
    attachments: row.message?.attachments.length ?? 0,
    markers: markers(row.message),
  };
}

type Session = {
  context: Context;
  workspace: string;
  version: string;
  expiresAt: number;
  check: (context: Context) => Promise<void>;
};
type Host = {
  api: Pick<CaptureService, "list" | "reveal">;
  resolve: () => Promise<Session | undefined>;
};

// The engines throw plain errors. Only known refusals change the public error category.
const refusals = new Set([
  "access denied",
  "missing link",
  "membership required",
  "ended session",
  "stale session",
  "generation changed",
  "roles changed",
  "inactive workspace",
]);

function errorStatus(error: unknown) {
  return error instanceof Error && refusals.has(error.message) ? 403 : 500;
}

export async function inspect(host: Host, input: unknown) {
  const parsed = query.safeParse(input);
  if (!parsed.success) return { status: 400 };
  const request = parsed.data;
  try {
    const session = await host.resolve();
    if (!session) return { status: 401 };
    const { context, workspace, version, expiresAt, check } = session;
    if (context.scope.kind === "live") return { status: 403 };
    if (request.version && request.version !== version) return { status: 409 };
    const until = Math.min(expiresAt, context.expires);
    if (until <= Date.now()) return { status: 410 };
    if (request.action === "list") {
      const rows = await host.api.list(context, request.filters);
      const records = rows.map(project);
      await check(context);
      const remainingMs =
        rows.reduce((end, row) => Math.min(end, row.expiresAt), until) - Date.now();
      if (remainingMs <= 0) return { status: 410 };
      return { status: 200, data: listing.parse({ workspace, version, remainingMs, records }) };
    }
    return await reveal(host.api, session, request);
  } catch (error) {
    return { status: errorStatus(error) };
  }
}

async function reveal(
  api: Host["api"],
  session: Session,
  request: Extract<Query, { action: "reveal" }>,
) {
  const { context, check, expiresAt } = session;
  const until = Math.min(expiresAt, context.expires);
  // A literal placeholder in provider text is no proof that the original exists.
  const rows = await api.list(context);
  const row = rows.find((item) => item.id === request.id);
  if (!row || row.expiresAt <= Date.now()) return { status: 410 };
  if (!markers(row.message).includes(request.index)) return { status: 400 };
  await check(context);
  const value = await api.reveal(context, row.id, request.index);
  await check(context);
  if (Math.min(row.expiresAt, until) <= Date.now()) return { status: 410 };
  return { status: 200, data: original.parse({ value }) };
}
