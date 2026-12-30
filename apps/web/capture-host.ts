import type { fixture as createFixture } from "./capture-fixtures.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { runnerImport, type Connect } from "vite";

type Fixtures = { fixture: typeof createFixture };
type Login = Awaited<ReturnType<Fixtures["fixture"]>>;
const path = "/__captures";
const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function local(request: IncomingMessage) {
  const { headers, socket } = request;
  const host = headers.host;
  return (
    request.method === "POST" &&
    request.url === "/" &&
    loopback.has(socket.remoteAddress ?? "") &&
    ["localhost", "127.0.0.1", "[::1]"].some((name) => host === name + ":" + socket.localPort) &&
    headers.origin === "http://" + host &&
    headers["content-type"] === "application/json"
  );
}

async function body(request: IncomingMessage): Promise<unknown> {
  let data = "";
  request.setEncoding("utf8");
  for await (const chunk of request) {
    if (typeof chunk !== "string" || data.length + chunk.length > 8192)
      throw new Error("Invalid body");
    data += chunk;
  }
  return JSON.parse(data);
}

function credential(request: IncomingMessage) {
  return request.headers.cookie?.match(/(?:^|; *)capture=([^;]+)/)?.[1] ?? "";
}

function action(input: unknown) {
  if (input && typeof input === "object" && "action" in input && Object.keys(input).length === 1)
    return input.action;
  return undefined;
}

export async function captureHost(server: { middlewares: Connect.Server }) {
  // The capture engine uses Uint8Array.toHex, which Node 24 lacks.
  if (!("toHex" in Uint8Array.prototype)) {
    await import(import.meta.resolve("core-js/actual/typed-array/to-hex.js"));
  }
  const {
    module: { fixture },
  } = await runnerImport<Fixtures>("./capture-fixtures.ts", {
    configFile: false,
    ssr: { noExternal: [/^@slashsuite\/smokeslash-/] },
  });
  const sessions = new Map<string, Login>();
  server.middlewares.use(path, (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Type", "application/json");
    if (!local(request)) {
      response.writeHead(403).end();
      return;
    }
    void dispatch(request, response).catch(() => response.writeHead(400).end());
  });

  function prune() {
    for (const [id, user] of sessions) if (user.expiresAt <= Date.now()) sessions.delete(id);
  }

  async function dispatch(request: IncomingMessage, response: ServerResponse) {
    const input = await body(request);
    const key = credential(request);
    const current = sessions.get(key);
    prune();
    const command = action(input);
    if (command === "login" || command === "logout") {
      current?.revoke();
      sessions.delete(key);
      const cookie = "HttpOnly; SameSite=Strict; Path=" + path;
      if (command === "login") {
        const id = crypto.randomUUID();
        sessions.set(id, await fixture());
        response.setHeader("Set-Cookie", `capture=${id}; ${cookie}`);
      } else response.setHeader("Set-Cookie", `capture=; Max-Age=0; ${cookie}`);
      response.writeHead(204).end();
      return;
    }
    if (!current || current.expiresAt <= Date.now()) {
      response.writeHead(current ? 410 : 401).end();
      return;
    }
    const result = await current.run(input);
    response.writeHead(result.status).end(JSON.stringify(result.data));
  }
}
