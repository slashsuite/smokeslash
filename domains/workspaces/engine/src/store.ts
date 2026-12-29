export type Workspace = Readonly<
  { kind: "uat"; workspaceId: string } | { kind: "smoke"; workspaceId: string; runId: string }
>;
export type Scope = Workspace | Readonly<{ kind: "live" }>;
type Boundary = Readonly<{ application: string; tenant?: string; scope: Scope }>;
type Target = Boundary & { readonly scope: Workspace };
export type RequestContext = Boundary &
  Readonly<{ actor: string; sessionId: string; requestId: string }>;
export const verified = Symbol("verified");
export const issuedContexts = new WeakMap<Context, number>();
export type Context = RequestContext &
  Readonly<{
    sessionBound?: true;
    roles: readonly string[];
    generation: number;
    issued: number;
    expires: number;
    [verified]: true;
  }>;
type Result<T> = T | Promise<T>;
export interface IdentityAuthority {
  authorize(request: RequestContext): Result<readonly string[] | null>;
}
export interface Persistence {
  write(context: Context, value: string, validUntil: number): Result<void>;
  list(context: Context): Result<readonly string[]>;
  cleanup(target: Target, limit: number): Result<{ deleted: number; done: boolean }>;
}
export type Replacement = RequestContext & Readonly<{ expires: number; generation: number }>;
export interface SessionFence {
  current(request: RequestContext): Result<number>;
  replace(expected: Context, next: Replacement): Result<void>;
}
export interface WorkspaceStore extends Persistence {
  readonly sessions?: SessionFence;
  create(target: Target, expires?: number): Result<void>;
  membership(target: Target, actor: string, grant: boolean): Result<void>;
  close(target: Target): Result<void>;
  expire(target: Target): Result<void>;
  generation(request: RequestContext): Result<number>;
}
export interface ReplayStore {
  claim(id: string, signature: string, leaseMs: number): Result<string>;
  finish(id: string, token: string): Result<void>;
}
export interface KeyPort {
  key(keyId: string, issuer: string, audience: string): Result<CryptoKey>;
}
export interface Hooks {
  status(scope: Scope): void;
  trace(attributes: Omit<RequestContext, "sessionId">): void;
  metrics(includeBusiness: boolean): void;
  capture(context: Context, target: string): Result<boolean>;
}
export function requireValid(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}
export function id(value: string) {
  requireValid(typeof value === "string" && value.trim(), "invalid id");
  return value;
}
function scopeOf(scope: Scope): Scope {
  requireValid(scope, "missing scope");
  let clean: Scope;
  if (scope.kind === "live") clean = { kind: "live" };
  else if (scope.kind === "uat") clean = { kind: "uat", workspaceId: id(scope.workspaceId) };
  else if (scope.kind === "smoke")
    clean = { kind: "smoke", workspaceId: id(scope.workspaceId), runId: id(scope.runId) };
  else throw new Error("invalid scope");
  requireValid(clean && Object.keys(clean).length === Object.keys(scope).length, "invalid scope");
  return Object.freeze(clean);
}
function boundary(b: Boundary) {
  const s = scopeOf(b.scope);
  return JSON.stringify([id(b.application), b.tenant === undefined ? null : id(b.tenant), s]);
}
export function requestOf(r: RequestContext): RequestContext {
  return Object.freeze({
    application: id(r.application),
    ...(r.tenant === undefined ? {} : { tenant: id(r.tenant) }),
    scope: scopeOf(r.scope),
    actor: id(r.actor),
    sessionId: id(r.sessionId),
    requestId: id(r.requestId),
  });
}
type Row = {
  state: "open" | "closed" | "expired" | "cleaned";
  generation: number;
  members: Map<string, number>;
  expires: number;
};
export class MemoryStore implements WorkspaceStore, ReplayStore {
  #now: () => number;
  #spaces = new Map<string, Row>();
  #records = new Map<string, string[]>();
  #claims = new Map<string, { signature: string; token: string; until: number; done: boolean }>();
  readonly sessions?: SessionFence;
  #current?: (request: RequestContext) => number;
  constructor(now = Date.now, fence?: (expected: RequestContext, next?: Replacement) => boolean) {
    if (fence) {
      const current = (r: RequestContext) => {
        requireValid(Object.is(fence(r), true), "stale session");
        return this.generation(r);
      };
      this.#current = current;
      this.sessions = {
        current,
        replace: (c, next) => {
          this.#key(c);
          requireValid(this.generation(next) === next.generation, "generation changed");
          requireValid(next.expires > now() && Object.is(fence(c, next), true), "stale session");
        },
      };
    }
    this.#now = now;
  }
  #target(t: Boundary) {
    const scope = scopeOf(t.scope);
    requireValid(scope.kind !== "live", "workspace required");
    return boundary({ ...t, scope });
  }
  create(t: Target, expires?: number) {
    const scope = scopeOf(t.scope);
    const key = this.#target({ ...t, scope });
    requireValid(!this.#spaces.has(key), "duplicate workspace");
    requireValid(
      scope.kind === "smoke"
        ? Number.isSafeInteger(expires) && Number(expires) > this.#now()
        : expires === undefined,
      "invalid expiry",
    );
    this.#spaces.set(key, {
      state: "open",
      generation: 1,
      members: new Map(),
      expires: expires ?? Infinity,
    });
  }
  #row(t: Boundary) {
    const row = this.#spaces.get(this.#target(t));
    requireValid(row, "unknown workspace");
    if (row.state === "open" && this.#now() >= row.expires) {
      row.state = "expired";
      row.generation++;
    }
    return row;
  }
  #open(t: Boundary) {
    const row = this.#row(t);
    requireValid(row.state === "open", "inactive workspace");
    return row;
  }
  membership(t: Target, actor: string, grant: boolean) {
    const row = this.#open(t);
    id(actor);
    if (!grant) row.members.delete(actor);
    else if (!row.members.has(actor)) row.members.set(actor, ++row.generation);
  }
  close(t: Target) {
    const row = this.#open(t);
    row.generation++;
    row.state = "closed";
  }
  expire(t: Target) {
    requireValid(this.#row(t).state === "expired", "expiry not due");
  }
  generation(r: RequestContext) {
    if (r.scope.kind === "live") return 0;
    const row = this.#open(r);
    const generation = row.members.get(r.actor);
    requireValid(generation !== undefined, "membership required");
    return generation;
  }
  #key(c: Context) {
    requireValid((issuedContexts.get(c) ?? 0) > this.#now(), "unverified context");
    requireValid(!c.sessionBound || this.#current, "session fence required");
    const generation = this.#current ? this.#current(c) : this.generation(c);
    requireValid(generation === c.generation && c.expires > this.#now(), "stale context");
    return boundary(c);
  }
  write(c: Context, value: string, validUntil = c.expires) {
    requireValid(validUntil > this.#now(), "expired attempt");
    const key = this.#key(c);
    const rows = this.#records.get(key) ?? [];
    rows.push(value);
    this.#records.set(key, rows);
  }
  list(c: Context) {
    return [...(this.#records.get(this.#key(c)) ?? [])];
  }
  cleanup(t: Target, limit: number) {
    requireValid(Number.isSafeInteger(limit) && limit > 0 && limit <= 1000, "invalid batch");
    const target = { ...t, scope: scopeOf(t.scope) };
    const row = this.#row(target);
    requireValid(row.state !== "open", "still open");
    const key = this.#target(target);
    const rows = this.#records.get(key);
    const deleted = Math.min(rows?.length ?? 0, limit);
    if (rows) rows.length -= deleted;
    if (!rows?.length) {
      this.#records.delete(key);
      row.members.clear();
      row.state = "cleaned";
    }
    return { deleted, done: row.state === "cleaned" };
  }
  claim(message: string, signature: string, leaseMs: number) {
    const old = this.#claims.get(message);
    const now = this.#now();
    requireValid(!old || (!old.done && old.until <= now && old.signature === signature), "replay");
    const token = crypto.randomUUID();
    this.#claims.set(message, { signature, token, until: now + leaseMs, done: false });
    return token;
  }
  finish(message: string, token: string) {
    const claim = this.#claims.get(message);
    requireValid(claim && claim.token === token && !claim.done, "lost lease");
    claim.done = true;
  }
}

export function assertIssued(context: Context): number {
  const deadline = issuedContexts.get(context);
  requireValid(deadline !== undefined, "unverified context");
  return deadline;
}

type Attributes = Record<string, string>;
type Choice = Exclude<Scope, { kind: "smoke" }>;
export type IssuerConfig = Pick<Config, "application" | "identity" | "now"> & {
  store: Pick<WorkspaceStore, "generation"> & { readonly sessions?: Pick<SessionFence, "current"> };
};
export type Config = {
  application: string;
  name: string;
  identity: IdentityAuthority;
  store: WorkspaceStore;
  keys: KeyPort;
  replay: ReplayStore;
  now?: () => number;
  switching?: {
    lifetimeMs: number;
    permitted(context: Context): Result<readonly Choice[]>;
  };
  features?: {
    keys: readonly string[];
    client: {
      getBooleanValue(key: string, fallback: boolean, context: Attributes): Promise<boolean>;
    };
  };
};

export function sessionMethods(
  { store, switching }: Config,
  check: (c: Context) => Promise<void>,
  now: () => number,
) {
  if (switching)
    requireValid(
      typeof store.sessions?.current === "function" && typeof store.sessions.replace === "function",
      "session fence required",
    );
  async function choices(c: Context) {
    if (!switching || c.scope.kind === "smoke") return [];
    const candidates = await switching.permitted(c);
    const allowed = await Promise.allSettled(
      candidates.map(async (candidate) => {
        const scope = scopeOf(candidate);
        requireValid(scope.kind !== "smoke", "interactive scope required");
        await store.generation(requestOf({ ...c, scope }));
        return scope;
      }),
    );
    return allowed.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  }
  return {
    async current(c: Context) {
      await check(c);
      const permitted = await choices(c);
      await check(c);
      return { scope: c.scope, choices: permitted };
    },
    async switchTo(c: Context, destination: Choice) {
      const scope = scopeOf(destination);
      await check(c);
      requireValid(switching && store.sessions, "fixed session");
      const permitted = await choices(c);
      requireValid(
        permitted.some((s) => JSON.stringify(s) === JSON.stringify(scope)),
        "destination denied",
      );
      const next = requestOf({ ...c, scope, sessionId: crypto.randomUUID() });
      const generation = await store.generation(next);
      await check(c);
      const expires = now() + switching.lifetimeMs;
      requireValid(Number.isSafeInteger(expires) && expires > now(), "invalid expiry");
      const replacement = Object.freeze({ ...next, generation, expires });
      await store.sessions.replace(c, replacement);
      return replacement;
    },
  };
}
