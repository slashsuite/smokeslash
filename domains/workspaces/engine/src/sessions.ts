import {
  type Context,
  type Scope,
  type WorkspaceStore,
  requestOf,
  requireValid,
  scopeOf,
} from "./store.js";

type Choice = Exclude<Scope, { kind: "smoke" }>;
export type SessionOptions = {
  switching?: {
    lifetimeMs: number;
    permitted(context: Context): Promise<readonly Choice[]> | readonly Choice[];
  };
  features?: {
    keys: readonly string[];
    client: {
      getBooleanValue(
        key: string,
        fallback: boolean,
        context: Record<string, string>,
      ): Promise<boolean>;
    };
  };
};

export function sessionMethods(
  { store, switching, features }: SessionOptions & { store: WorkspaceStore },
  check: (c: Context) => Promise<void>,
  now: () => number,
) {
  if (switching)
    requireValid(
      typeof store.sessions?.current === "function" && typeof store.sessions.replace === "function",
      "session fence required",
    );
  const keys = new Set(features?.keys);
  async function choices(c: Context) {
    if (!switching || c.scope.kind === "smoke") return [];
    const candidates = await switching.permitted(c);
    const allowed = await Promise.all(
      candidates.map(async (candidate) => {
        const scope = scopeOf(candidate);
        if (scope.kind === "smoke") return undefined;
        try {
          await store.generation(requestOf({ ...c, scope }));
          return scope;
        } catch {
          // A missing grant or unavailable workspace cannot be offered.
          return undefined;
        }
      }),
    );
    return allowed.filter((scope) => scope !== undefined);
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
    async enabled(c: Context, key: string) {
      await check(c);
      if (!features || !keys.has(key)) return false;
      const { application, tenant, actor, scope } = c;
      let result = false;
      try {
        result = Object.is(
          await features.client.getBooleanValue(key, false, {
            targetingKey: actor,
            application,
            ...(tenant === undefined ? {} : { tenant }),
            kind: scope.kind,
            ...(scope.kind === "live" ? {} : { workspaceId: scope.workspaceId }),
            ...(scope.kind === "smoke" ? { runId: scope.runId } : {}),
          }),
          true,
        );
      } catch {
        return false;
      }
      await check(c);
      return result;
    },
  };
}
