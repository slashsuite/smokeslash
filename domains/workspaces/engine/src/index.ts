import { sessionMethods, type Config, type IssuerConfig } from "./store.js";
import {
  type Context,
  type RequestContext,
  type Hooks,
  requestOf,
  verified,
  issuedContexts,
  id,
  requireValid,
} from "./store.js";
export {
  MemoryStore,
  assertIssued,
  type Scope,
  type Context,
  type RequestContext,
  type Workspace,
  type Hooks,
  type IdentityAuthority,
  type KeyPort,
  type ReplayStore,
  type WorkspaceStore,
  type Persistence,
  type Replacement,
  type SessionFence,
} from "./store.js";
type Route = { issuer: string; audience: string; operation: string; payload: string };
export type Envelope = Readonly<{ body: string; signature: string }>;
type Claims = Omit<Route, "payload"> & {
  digest: string;
  messageId: string;
  keyId: string;
  context: Omit<Context, symbol>;
  issued: number;
  expires: number;
};
function bytes(s: string) {
  requireValid(typeof s === "string" && s.isWellFormed(), "invalid text");
  return new TextEncoder().encode(s);
}
function requireKey(key: CryptoKey) {
  const algorithm = key.algorithm;
  requireValid(
    algorithm.name === "HMAC" &&
      "hash" in algorithm &&
      record(algorithm.hash) &&
      algorithm.hash.name === "SHA-256",
    "invalid key",
  );
}
function hex(buffer: ArrayBuffer) {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function decode(signature: string) {
  const out = new Uint8Array(32);
  for (let i = 0; i < out.length; i++)
    out[i] = Number.parseInt(signature.slice(i * 2, i * 2 + 2), 16);
  return out;
}
const digest = async (s: string) => hex(await crypto.subtle.digest("SHA-256", bytes(s)));
const lifetime = 300_000;
const clockSkew = 1000;

function record(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}
const isString = (v: unknown) => typeof v === "string";
const hasKind = (scope: unknown) => record(scope) && isString(scope.kind);
function isClaims(v: unknown): v is Claims {
  if (!record(v) || !record(v.context)) return false;
  const c = v.context;
  return (
    [v.keyId, v.issuer, v.audience, v.operation, v.digest, v.messageId].every(isString) &&
    [c.application, c.actor, c.sessionId, c.requestId].every(isString) &&
    [v.issued, v.expires, c.generation, c.issued, c.expires].every(Number.isSafeInteger) &&
    (c.tenant === undefined || typeof c.tenant === "string") &&
    Array.isArray(c.roles) &&
    c.roles.every(isString) &&
    hasKind(c.scope)
  );
}
function authorizer({ application, identity }: IssuerConfig) {
  return async function authorize(r: RequestContext, limit?: readonly string[]) {
    requireValid(r.application === application, "wrong application");
    const roles = await identity.authorize(r);
    requireValid(Array.isArray(roles), "ended session");
    const current = Object.freeze([...new Set(roles.map(id))].toSorted());
    if (!limit) return current;
    const requested = Object.freeze(limit.map(id));
    for (const role of requested) requireValid(current.includes(role), "roles changed");
    return requested;
  };
}
function freshness(now: () => number) {
  return function fresh(c: Omit<Context, symbol>) {
    requireValid(
      Number.isSafeInteger(c.issued) &&
        c.issued <= now() + clockSkew &&
        c.expires === c.issued + lifetime &&
        c.expires > now(),
      "expired context",
    );
  };
}
function issuance(config: IssuerConfig) {
  const { application, store, now = Date.now } = config;
  id(application);
  const trusted = new WeakSet<Context>();
  const authorize = authorizer(config);
  const currentGeneration = (r: RequestContext) =>
    store.sessions ? store.sessions.current(r) : store.generation(r);
  async function enter(input: RequestContext, limit?: readonly string[]) {
    if ("sessionBound" in input && input.sessionBound)
      requireValid(store.sessions, "session fence required");
    const r = requestOf(input);
    const issued = now();
    const roles = await authorize(r, limit);
    const generation = await currentGeneration(r);
    const c = Object.freeze({
      ...r,
      ...(store.sessions ? { sessionBound: true as const } : {}),
      roles,
      generation,
      issued,
      expires: issued + lifetime,
      [verified]: true as const,
    });
    issuedContexts.set(c, c.expires);
    fresh(c);
    trusted.add(c);
    return c;
  }
  const fresh = freshness(now);
  async function check(c: Context) {
    requireValid(trusted.has(c) && (issuedContexts.get(c) ?? 0) > now(), "unverified context");
    fresh(c);
    await authorize(requestOf(c), c.roles);
    requireValid((await currentGeneration(c)) === c.generation, "generation changed");
    fresh(c);
    requireValid((issuedContexts.get(c) ?? 0) > now(), "expired attempt");
  }
  return { enter, check, fresh };
}
export function contextIssuer(config: IssuerConfig) {
  const { enter } = issuance(config);
  return { enter: (input: RequestContext): Promise<Context> => enter(input) };
}
export function service(config: Config) {
  const { store, now = Date.now } = config;
  id(config.name);
  const { enter, check, fresh } = issuance(config);
  return {
    enabled: evaluator(config, check),
    ...sessionMethods(config, check, now),
    enter: (input: RequestContext) => enter(input),
    check,
    send: sender(config, check),
    receive: receiver(config, check, enter, fresh),
    async write(c: Context, value: string) {
      await check(c);
      await store.write(c, value, issuedContexts.get(c) ?? 0);
    },
    async list(c: Context) {
      await check(c);
      return store.list(c);
    },
    async observe(c: Context, h: Hooks) {
      await check(c);
      h.status(c.scope);
      const { sessionId: _credential, ...trace } = requestOf(c);
      h.trace(trace);
      h.metrics(c.scope.kind === "live");
    },
    async delivery(c: Context, h: Hooks, target?: string) {
      await check(c);
      if (c.scope.kind === "live") return { kind: "real" } as const;
      requireValid(target && Object.is(await h.capture(c, target), true), "capture required");
      await check(c);
      return { kind: "capture", target } as const;
    },
  };
}
function sender({ name, keys, now = Date.now }: Config, check: (c: Context) => Promise<void>) {
  return async function send(
    c: Context,
    route: Omit<Route, "issuer"> & { keyId: string; messageId: string },
  ): Promise<Envelope> {
    const { audience, operation, payload, keyId, messageId } = route;
    await check(c);
    const key = await keys.key(id(keyId), name, id(audience));
    requireKey(key);
    const issued = now();
    const claims: Claims = {
      issuer: name,
      audience,
      operation: id(operation),
      digest: await digest(payload),
      keyId,
      messageId: id(messageId),
      context: c,
      issued,
      expires: Math.min(c.expires, issued + lifetime),
    };
    const body = JSON.stringify(claims);
    const signature = hex(await crypto.subtle.sign("HMAC", key, bytes(body)));
    await check(c);
    return { body, signature };
  };
}
function receiver(
  { name, application, keys, replay, now = Date.now }: Config,
  check: (c: Context) => Promise<void>,
  enter: (r: RequestContext, limit: readonly string[]) => Promise<Context>,
  fresh: (c: Omit<Context, symbol>) => void,
) {
  return async function receive(
    envelope: Envelope,
    expected: Omit<Route, "audience">,
    work: (c: Context) => Promise<void>,
    local?: Context,
  ) {
    const { body, signature } = envelope;
    requireValid(typeof body === "string" && typeof signature === "string", "invalid envelope");
    const { issuer, operation, payload } = expected;
    const claims: unknown = JSON.parse(body);
    requireValid(isClaims(claims), "invalid claims");
    const key = await keys.key(id(claims.keyId), id(issuer), name);
    requireKey(key);
    requireValid(
      /^[a-f0-9]{64}$/.test(signature) &&
        (await crypto.subtle.verify("HMAC", key, decode(signature), bytes(body))),
      "signature",
    );
    requireValid(
      claims.issuer === issuer &&
        claims.audience === name &&
        claims.operation === id(operation) &&
        claims.digest === (await digest(payload)),
      "route mismatch",
    );
    const validTime = () => {
      requireValid(
        claims.issued <= now() + clockSkew &&
          claims.expires > now() &&
          claims.expires <= claims.issued + lifetime,
        "expired envelope",
      );
    };
    validTime();
    const prior = claims.context;
    fresh(prior);
    const c = await enter(prior, prior.roles);
    requireValid(c.generation === prior.generation, "generation changed");

    if (local !== undefined) {
      await check(local);
      requireValid(
        JSON.stringify(requestOf(local)) === JSON.stringify(requestOf(c)),
        "conflicting context",
      );
    }
    const message = JSON.stringify([
      application,
      c.tenant ?? null,
      c.scope,
      name,
      issuer,
      id(claims.messageId),
    ]);
    const until = Math.min(claims.expires, now() + 30000);
    const token = await replay.claim(message, signature, 30000);
    issuedContexts.set(c, until);
    try {
      await check(c);
      validTime();
      await work(c);
      await replay.finish(message, token);
    } finally {
      issuedContexts.delete(c);
    }
  };
}

function evaluator({ features }: Config, check: (c: Context) => Promise<void>) {
  const keys = new Set(features?.keys);
  return async function enabled(c: Context, key: string) {
    await check(c);
    if (!features || !keys.has(key)) return false;
    const { application, tenant, actor, scope } = c;
    const attributes: Record<string, string> = { targetingKey: actor, application, ...scope };
    if (tenant) attributes.tenant = tenant;
    let result: unknown;
    try {
      result = await features.client.getBooleanValue(key, false, attributes);
    } catch {
      return false;
    }
    await check(c);
    return result === true;
  };
}
