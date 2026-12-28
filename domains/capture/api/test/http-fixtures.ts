import { captureHarness } from "./harness.ts";
import { type Context, type Scope } from "@slashsuite/smokeslash-workspaces";
import { type Provider, type Target } from "@slashsuite/smokeslash-capture";
import { calendarProvider, gmailProvider } from "../src/index.ts";
import { createCaptureHttpFake, createTrustedCaptureContext } from "../src/http.ts";
import { isPlainObject, SYNTHETIC_TOKEN_PREFIX } from "../src/http-types.ts";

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
  const {
    api,
    store,
    sender,
    workspaces,
    create: createWorkspace,
  } = await captureHarness(
    defaultTarget,
    [gmailProvider, calendarProvider, ...extraProviders],
    now,
  );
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
