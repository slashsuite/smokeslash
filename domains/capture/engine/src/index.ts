import { assertIssued, type Context } from "@slashsuite/smokeslash-workspaces";
import type {
  Capture,
  CaptureRequest,
  CaptureService,
  Config,
  Entry,
  Provider,
  Reply,
} from "./types.ts";
import { redact } from "./redact.ts";
export type * from "./types.ts";
export { MemoryCaptureStore } from "./memory.ts";

export class CaptureStoreError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : "Capture transaction failed", { cause });
    this.name = "CaptureStoreError";
  }
}

async function transact(
  store: Config["store"],
  c: Context,
  append: (entries: readonly Entry[]) => Entry,
) {
  const validUntil = assertIssued(c);
  try {
    return await store.transact(c, validUntil, append);
  } catch (cause) {
    throw new CaptureStoreError(cause);
  }
}

export function encodeRequest({ idempotencyKey, resource, body }: CaptureRequest) {
  return JSON.stringify({ idempotencyKey, resource, body });
}
function decode(payload: string): CaptureRequest {
  const r: unknown = JSON.parse(payload);
  if (
    !r ||
    typeof r !== "object" ||
    !("body" in r) ||
    ("idempotencyKey" in r && typeof r.idempotencyKey !== "string") ||
    ("resource" in r && typeof r.resource !== "string")
  )
    throw new Error("invalid request");
  return r;
}
function visible(entry: Extract<Entry, { type: "capture" }>): Capture {
  const { links: _links, ...capture } = entry;
  return capture;
}
function captures(entries: readonly Entry[]) {
  return entries.filter((e) => e.type === "capture");
}
function find(entries: readonly Entry[], id: string) {
  const entry = captures(entries).find((e) => e.id === id);
  if (!entry) throw new Error("missing capture");
  return entry;
}
function pendingFault(
  entries: readonly Entry[],
  matching: readonly Capture[],
  base: Pick<Capture, "provider" | "operation">,
) {
  const consumed = new Set(matching.map((e) => e.fault));
  return entries
    .filter((e) => e.type === "fault")
    .find(
      (e) => e.provider === base.provider && e.operation === base.operation && !consumed.has(e.id),
    );
}
function decide(
  entries: readonly Entry[],
  provider: Provider,
  request: CaptureRequest,
  base: Omit<Capture, "attempt" | "outcome" | "response">,
): Entry {
  const history = captures(entries).filter((e) => e.provider === provider.name);
  const matching = history.filter((e) => e.operation === base.operation);
  const attempts = matching.filter((e) =>
    request.idempotencyKey === undefined
      ? e.idempotencyKey === undefined && e.requestId === base.requestId
      : e.idempotencyKey === request.idempotencyKey,
  );
  const prior =
    request.idempotencyKey === undefined
      ? undefined
      : attempts.find((e) => e.outcome === "accepted" || e.outcome === "timeout");
  const row = { ...base, attempt: attempts.length + 1, links: [] };
  const fault = pendingFault(entries, matching, base);
  const attempt = fault ? { ...row, fault: fault.id } : row;
  if (fault?.kind === "refuse")
    return { ...attempt, outcome: "refused", response: provider.refusal };
  if (prior) {
    if (prior.digest !== base.digest)
      return {
        ...attempt,
        outcome: "refused",
        response: { status: 409, body: { error: "key conflict" } },
      };
    return { ...attempt, outcome: fault ? "timeout" : "duplicate", response: prior.response };
  }
  const result = provider.handle(base.operation, request, history.map(visible), base.at);
  if (!result.accepted) return { ...attempt, outcome: "refused", response: result.response };
  return {
    ...attempt,
    ...redact(result.message),
    outcome: fault ? "timeout" : "accepted",
    response: result.response,
  };
}

function intake(
  config: Config,
  route: (provider: string, operation: string) => Provider,
  stamp: () => Pick<Capture, "at" | "id" | "expiresAt">,
) {
  const { workspaces, store } = config;
  return async function accept({
    issuer,
    provider,
    operation,
    envelope,
    payload,
  }: Parameters<CaptureService["accept"]>[0]) {
    if (!config.issuers.includes(issuer)) throw new Error("unknown issuer");
    const p = route(provider, operation);
    let reply: Reply | undefined;
    await workspaces.receive(
      envelope,
      { issuer, operation: `${provider}.${operation}`, payload },
      async (c) => {
        if (c.scope.kind === "live") throw new Error("workspace required");
        const request = decode(payload);
        const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
        const digest = new Uint8Array(hash).toHex();
        const entry = await transact(store, c, (entries) =>
          decide(entries, p, request, {
            ...stamp(),
            type: "capture",
            provider,
            operation,
            issuer,
            actor: c.actor,
            requestId: c.requestId,
            digest,
            ...(request.idempotencyKey !== undefined && {
              idempotencyKey: request.idempotencyKey,
            }),
          }),
        );
        if (entry.type !== "capture") throw new Error("invalid store result");
        reply =
          entry.outcome === "timeout"
            ? { kind: "timeout", captureId: entry.id }
            : { kind: "response", captureId: entry.id, response: entry.response };
      },
    );
    if (!reply) throw new Error("missing reply");
    return reply;
  };
}

export function captureService(config: Config): CaptureService {
  const { workspaces, store, now = Date.now, retentionMs = 86400000 } = config;
  if (!Number.isSafeInteger(retentionMs) || retentionMs <= 0) throw new Error("invalid retention");
  const providers = new Map<string, Provider>();
  for (const p of config.providers) {
    if (!p.name.trim() || p.name.includes(".") || providers.has(p.name))
      throw new Error("invalid provider");
    providers.set(p.name, p);
  }
  function route(name: string, operation: string) {
    const p = providers.get(name);
    if (!p || !p.operations.includes(operation)) throw new Error("unknown route");
    return p;
  }
  function stamp() {
    const at = now();
    return { at, id: crypto.randomUUID(), expiresAt: at + retentionMs };
  }
  async function authorize(c: Context, roles = config.inspectors) {
    await workspaces.check(c);
    if (c.scope.kind === "live" || !c.roles.some((r) => roles.includes(r)))
      throw new Error("access denied");
  }
  return {
    accept: intake(config, route, stamp),
    async list(c, filter = {}) {
      await authorize(c);
      return captures(await store.read(c))
        .filter(
          (e) =>
            (filter.provider === undefined || e.provider === filter.provider) &&
            (filter.operation === undefined || e.operation === filter.operation) &&
            (filter.requestId === undefined || e.requestId === filter.requestId) &&
            (filter.idempotencyKey === undefined || e.idempotencyKey === filter.idempotencyKey),
        )
        .map(visible);
    },
    async reveal(c, id, link) {
      await authorize(c, config.revealers);
      const value = find(await store.read(c), id).links[link];
      if (!Number.isSafeInteger(link) || typeof value !== "string") throw new Error("missing link");
      return value;
    },
    async inject(c, { provider, operation, kind }) {
      await authorize(c);
      route(provider, operation);
      if (kind !== "timeout" && kind !== "refuse") throw new Error("invalid fault");
      await transact(store, c, () => ({
        ...stamp(),
        type: "fault",
        provider,
        operation,
        kind,
      }));
    },
    async callback(c, captureId, event) {
      await authorize(c);
      let payload: unknown;
      await transact(store, c, (entries) => {
        const capture = visible(find(entries, captureId));
        const p = route(capture.provider, capture.operation);
        if (!p.callback) throw new Error("unsupported callback");
        const time = stamp();
        payload = p.callback(capture, event, time.at);
        return { ...time, type: "callback", captureId, event };
      });
      return payload;
    },
  };
}
