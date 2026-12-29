// Local Vite only. Each synthetic login owns a separate store and identity.
import type { service, RequestContext } from "@slashsuite/smokeslash-workspaces";
import type { WorkspaceChoice, WorkspaceScope } from "@slashsuite/smokeslash-workspaces-ui";
import { runnerImport, type Connect } from "vite";
import type { IncomingMessage, ServerResponse } from "node:http";

const live = { kind: "live" } as const;
const rehearsal = { kind: "uat", workspaceId: "pier" } as const;
const label = "Pier rehearsal";
const lifetimeMs = 3600000;

function destination(value: unknown): WorkspaceScope {
  if (typeof value === "object" && value && "kind" in value) {
    if (value.kind === "live" && Object.keys(value).length === 1) return live;
    if (
      value.kind === "uat" &&
      "workspaceId" in value &&
      value.workspaceId === rehearsal.workspaceId &&
      Object.keys(value).length === 2
    )
      return rehearsal;
  }
  throw new Error("Unavailable workspace");
}

type Engine = typeof import("@slashsuite/smokeslash-workspaces");
function login({ MemoryStore, service }: Engine) {
  const actor = crypto.randomUUID();
  const application = "harbour";
  let row: RequestContext = {
    application,
    actor,
    sessionId: crypto.randomUUID(),
    requestId: crypto.randomUUID(),
    scope: rehearsal,
  };
  let form = crypto.randomUUID();
  let expires = Date.now() + lifetimeMs;
  let permitted = true;
  const store = new MemoryStore(Date.now, (expected, next) => {
    if (
      expected.sessionId !== row.sessionId ||
      expected.actor !== actor ||
      expected.application !== application ||
      expires <= Date.now() ||
      expected.scope.kind !== row.scope.kind
    )
      return false;
    if (next) {
      if (!permitted) return false;
      row = next;
      expires = next.expires;
      form = crypto.randomUUID();
    }
    return true;
  });
  const target = { application, scope: rehearsal };
  store.create(target);
  store.membership(target, actor, true);
  const api = service({
    name: "inspections",
    application,
    store,
    replay: store,
    identity: { authorize: () => ["staff"] },
    keys: {
      key: () => {
        throw new Error("No signed work");
      },
    },
    switching: { lifetimeMs, permitted: () => (permitted ? [live, rehearsal] : []) },
  });
  const enter = () => api.enter({ ...row, requestId: crypto.randomUUID() });
  return {
    ...operations(api, enter, () => form),

    expired: () => Date.now() >= expires,
    deny: () => {
      permitted = false;
    },
    revoke: () => {
      store.membership(target, actor, false);
      if (row.scope.kind === "uat") expires = 0;
    },
  };
}

function operations(
  api: ReturnType<typeof service>,
  enter: () => ReturnType<typeof api.enter>,
  versionOf: () => string,
) {
  const receipts: { capture: string[]; simulation: string[] } = { capture: [], simulation: [] };
  const delivery = (context: Awaited<ReturnType<typeof enter>>) =>
    api.delivery(
      context,
      {
        status: () => {},
        trace: () => {},
        metrics: () => {},
        capture: (request, target) => request.scope.kind === "uat" && target === "local",
      },
      "local",
    );
  async function read() {
    const form = versionOf();
    const context = await enter();
    const { scope, choices } = await api.current(context);
    const records = await api.list(context);
    const provider = await delivery(context);
    await api.check(context);
    const options: WorkspaceChoice[] = choices.map((c) =>
      c.kind === "live" ? live : { ...rehearsal, name: label },
    );
    return {
      form,
      scope,
      choices: options,
      records: records.map((text, id) => ({ id, text })),
      report: records.length,
      receipts: scope.kind === "live" ? receipts.simulation : receipts.capture,
      state:
        scope.kind === "live"
          ? { mode: "live" }
          : {
              mode: "test",
              kind: "uat",
              name: label,
              serverNow: Date.now(),
              delivery: provider.kind === "capture" ? "captured" : "unverified",
            },
      provider: provider.kind === "capture" ? "Capture only" : "Live simulation",
    };
  }
  async function mutate(action: string, version: unknown, data: unknown) {
    if (version !== versionOf()) throw new Error("Old form");
    const context = await enter();
    if (action === "switch") await api.switchTo(context, destination(data));
    else if (action === "save" && typeof data === "string" && data.trim()) {
      const route = await delivery(context);
      await api.write(context, data);
      if (route.kind === "capture") receipts.capture.push("Captured locally: " + data);
      else receipts.simulation.push("Simulated locally: " + data);
    } else throw new Error("Invalid action");
  }
  return { read, mutate };
}
async function body(request: IncomingMessage): Promise<unknown> {
  let data = "";
  request.setEncoding("utf8");
  for await (const chunk of request) {
    if (typeof chunk !== "string" || data.length + chunk.length > 2048)
      throw new Error("Invalid body");
    data += chunk;
  }
  return JSON.parse(data);
}

export async function workspaceHost(server: { middlewares: Connect.Server }) {
  // Resolve the workspace package's TypeScript sources only for local servers.
  const { module: engine } = await runnerImport<Engine>("@slashsuite/smokeslash-workspaces", {
    configFile: false,
    ssr: { noExternal: ["@slashsuite/smokeslash-workspaces"] },
  });
  const logins = new Map<string, ReturnType<typeof login>>();
  server.middlewares.use("/__inspection", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json");
    const action = req.url?.slice(1);
    const binding = credential(req);
    if (!valid(req)) {
      res.writeHead(403).end();
      return;
    }
    for (const [id, entry] of logins) if (entry.expired()) logins.delete(id);
    let user = logins.get(binding);
    if (!user && action === "login") {
      const key = crypto.randomUUID();
      user = login(engine);
      logins.set(key, user);
      res.setHeader(
        "Set-Cookie",
        `inspection=${key}; HttpOnly; SameSite=Strict; Path=/__inspection`,
      );
    }
    if (!user) {
      if (action === "current") res.end(JSON.stringify({ signedOut: true }));
      else res.writeHead(401).end();
      return;
    }
    void dispatch(user, action ?? "", req, res).catch(() => res.writeHead(409).end());
  });
}

function valid(req: IncomingMessage) {
  return (
    req.method === "POST" &&
    req.headers["x-inspection"] === "staff" &&
    (!req.headers.origin || req.headers.origin === `http://${req.headers.host}`)
  );
}
async function dispatch(
  user: ReturnType<typeof login>,
  action: string,
  req: IncomingMessage,
  res: ServerResponse,
) {
  if (action === "current" || action === "login") res.end(JSON.stringify(await user.read()));
  else {
    if (action === "deny") user.deny();
    else if (action === "revoke") user.revoke();
    else await user.mutate(action, req.headers["if-match"], await body(req));
    res.writeHead(204).end();
  }
}
function credential(req: IncomingMessage) {
  return req.headers.cookie?.match(/(?:^|; )inspection=([^;]+)/)?.[1] ?? "";
}
