import type { Context, Envelope, service, WorkspaceStore } from "@slashsuite/smokeslash-workspaces";
export type Target = Parameters<WorkspaceStore["close"]>[0];
type Result<T> = T | Promise<T>;
type Timed = { id: string; at: number; expiresAt: number };
export type Fault = { provider: string; operation: string; kind: "refuse" | "timeout" };
export type Capture = Readonly<
  Timed & {
    type: "capture";
    provider: string;
    operation: string;
    requestId: string;
    actor: string;
    issuer: string;
    attempt: number;
    idempotencyKey?: string;
    digest: string;
    outcome: "accepted" | "duplicate" | "refused" | "timeout";
    message?: Message;
    response: ProviderResponse;
    fault?: string;
  }
>;
export type Entry =
  | (Capture & { links: readonly string[] })
  | (Timed & Fault & { type: "fault" })
  | (Timed & { type: "callback"; captureId: string; event: string });
export type CaptureRequest = Readonly<{
  idempotencyKey?: string;
  resource?: string;
  body: unknown;
}>;

export type Message = Readonly<{
  recipients: readonly string[];
  content: string;
  template?: { name: string; language: string; variables: readonly string[] };
  attachments: readonly { name: string; mediaType: string; size: number; sha256: string }[];
  resource?: string; // e.g. calendar event id
}>;
export type ProviderResponse = Readonly<{ status: number; body: unknown }>;
export type Decision =
  | { accepted: true; message: Message; response: ProviderResponse }
  | { accepted: false; reason: string; response: ProviderResponse };

export interface Provider {
  // the extension point
  name: string;
  operations: readonly string[];
  refusal: ProviderResponse; // used for injected refusals
  handle(
    operation: string,
    request: CaptureRequest,
    history: readonly Capture[],
    now: number,
  ): Decision; // synchronous, pure apart from new IDs
  callback?(capture: Capture, event: string, now: number): unknown;
}

export type Config = {
  workspaces: ReturnType<typeof service>; // its name is the envelope audience, e.g. "capture"
  store: CaptureStore;
  providers: readonly Provider[];
  issuers: readonly string[];
  inspectors: readonly string[]; // roles
  revealers: readonly string[]; // roles
  retentionMs?: number; // default 24 hours
  now?: () => number;
};
export interface CaptureService {
  accept(input: {
    envelope: Envelope;
    issuer: string;
    provider: string;
    operation: string;
    payload: string;
  }): Promise<Reply>;
  list(
    c: Context,
    filter?: { provider?: string; operation?: string; requestId?: string; idempotencyKey?: string },
  ): Promise<readonly Capture[]>;
  reveal(c: Context, captureId: string, link: number): Promise<string>;
  inject(
    c: Context,
    fault: { provider: string; operation: string; kind: "refuse" | "timeout" },
  ): Promise<void>;
  callback(c: Context, captureId: string, event: string): Promise<unknown>;
}
export type Reply =
  | { kind: "response"; captureId: string; response: ProviderResponse }
  | { kind: "timeout"; captureId: string };

export interface CaptureStore {
  transact(
    c: Context,
    validUntil: number,
    decide: (entries: readonly Entry[]) => Entry,
  ): Entry | Promise<Entry>; // atomic per partition
  read(c: Context): readonly Entry[] | Promise<readonly Entry[]>;
  remove(target: Target, limit: number): Result<{ deleted: number; done: boolean }>; // privileged
  purge(limit: number): Result<number>; // privileged
}
