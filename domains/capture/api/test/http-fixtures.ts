import { MemoryStore, service, type Context, type Scope } from "@slashsuite/smokeslash-workspaces";
import {
  captureService,
  MemoryCaptureStore,
  type Provider,
  type Target,
} from "@slashsuite/smokeslash-capture";
import { calendarProvider, gmailProvider } from "../src/index.ts";
import { createCaptureHttpFake, createTrustedCaptureContext } from "../src/http.ts";
import {
  isPlainObject,
  parseRequiredJsonBody,
  SYNTHETIC_TOKEN_PREFIX,
  type HttpProviderAdapter,
} from "../src/http-types.ts";

export const GMAIL_TOKEN = `${SYNTHETIC_TOKEN_PREFIX}gmail_token_001`;
export const CALENDAR_TOKEN = `${SYNTHETIC_TOKEN_PREFIX}calendar_token_001`;
export const COMBINED_TOKEN = `${SYNTHETIC_TOKEN_PREFIX}google_combined_001`;

export const defaultTarget: Target = {
  application: "app",
  tenant: "tenant-a",
  scope: { kind: "smoke", workspaceId: "ws-a", runId: "run-a" },
};

export function expectRecord(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) throw new Error("expected JSON object");
  return value;
}

export function expectString(value: unknown): string {
  if (typeof value !== "string") throw new Error("expected string");
  return value;
}

export async function setupHttpCapture(extraProviders: readonly Provider[] = []) {
  let currentTime = Date.UTC(2026, 11, 26, 20, 0, 0);
  const now = () => currentTime;
  const advance = (ms: number) => {
    currentTime += ms;
  };
  const spaces = new MemoryStore(now);
  const store = new MemoryCaptureStore(spaces, now);
  const key = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
  const options = {
    now,
    store: spaces,
    replay: spaces,
    keys: { key: () => key },
    identity: {
      authorize: ({ actor }: { actor: string }) =>
        actor === "admin" ? ["inspect", "reveal"] : [actor],
    },
  };
  const workspaces = service({
    ...options,
    application: defaultTarget.application,
    name: "capture",
  });
  const sender = service({ ...options, application: defaultTarget.application, name: "sender" });
  const api = captureService({
    workspaces,
    now,
    store,
    providers: [gmailProvider, calendarProvider, ...extraProviders],
    issuers: ["sender"],
    inspectors: ["inspect"],
    revealers: ["reveal"],
    retentionMs: 60_000,
  });

  function createWorkspace(t: Target) {
    spaces.create(t, t.scope.kind === "smoke" ? now() + 200_000 : undefined);
    for (const actor of ["admin", "inspect", "reveal"]) spaces.membership(t, actor, true);
  }

  createWorkspace(defaultTarget);

  async function enterFor(
    t: { application: string; tenant?: string; scope: Scope },
    actor = "admin",
  ) {
    const req = { ...t, sessionId: `sess-${actor}`, requestId: `req-${actor}`, actor };
    return {
      inspector: await workspaces.enter(req),
      source: await sender.enter(req),
    };
  }

  function makeFake(
    source: Context,
    opts: {
      credentials?: readonly { token: string; providers: readonly string[] }[];
      adapters?: readonly HttpProviderAdapter[];
      maxRequestBytes?: number;
    } = {},
  ) {
    const context = createTrustedCaptureContext({
      sender,
      context: source,
      issuer: "sender",
      audience: "capture",
      keyId: "key",
    });
    return createCaptureHttpFake({
      capture: api,
      context,
      credentials: opts.credentials ?? [
        { token: GMAIL_TOKEN, providers: ["gmail"] },
        { token: CALENDAR_TOKEN, providers: ["calendar"] },
        { token: COMBINED_TOKEN, providers: ["gmail", "calendar"] },
      ],
      ...(opts.adapters !== undefined && { adapters: opts.adapters }),
      ...(opts.maxRequestBytes !== undefined && { maxRequestBytes: opts.maxRequestBytes }),
    });
  }

  const primary = await enterFor(defaultTarget);
  const fake = makeFake(primary.source);

  return {
    api,
    store,
    createWorkspace,
    enterFor,
    makeFake,
    inspector: primary.inspector,
    source: primary.source,
    fake,
    advance,
  };
}

export function jsonReq(
  url: string,
  opts: {
    method?: string;
    token?: string | null;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): Request {
  const headers = new Headers(opts.headers);
  if (opts.token !== null) {
    headers.set("authorization", `Bearer ${opts.token ?? COMBINED_TOKEN}`);
  }
  if (opts.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json; charset=utf-8");
  }
  return new Request(url, {
    method: opts.method ?? "POST",
    headers,
    ...(opts.body !== undefined && {
      body: typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body),
    }),
  });
}

export const stubWhatsappProvider: Provider = {
  name: "whatsapp",
  operations: ["send"],
  refusal: { status: 503, body: { error: { message: "Temporarily unavailable", code: 2 } } },
  handle(operation, request) {
    if (operation !== "send") {
      return {
        accepted: false,
        reason: "unsupported",
        response: { status: 400, body: { error: { message: "Unsupported", code: 100 } } },
      };
    }
    return {
      accepted: true,
      message: {
        recipients: ["+27000000001"],
        content: "Synthetic WhatsApp message",
        attachments: [],
        resource: request.resource ?? "phone-1",
      },
      response: {
        status: 200,
        body: { messaging_product: "whatsapp", messages: [{ id: "wamid.synthetic001" }] },
      },
    };
  },
};

export const stubWhatsappHttpAdapter: HttpProviderAdapter = {
  provider: "whatsapp",
  match(method, url) {
    const match = /^\/v21\.0\/([^/]+)\/messages$/.exec(url.pathname);
    if (!match) return { kind: "none" };
    if (method !== "POST") return { kind: "method_not_allowed", allow: ["POST"] };
    const phoneNumberId = match[1] ?? "";
    return {
      kind: "matched",
      provider: "whatsapp",
      operation: "send",
      async parse(request, _url, maxRequestBytes) {
        const parsed = await parseRequiredJsonBody(request, maxRequestBytes);
        if (!parsed.ok) return parsed;
        return { ok: true, request: { resource: phoneNumberId, body: parsed.body } };
      },
    };
  },
  formatError(error) {
    return {
      status: error.status,
      body: { error: { message: error.message, type: "OAuthException", code: error.status } },
    };
  },
};
