import { MemoryStore, service, type Context } from "@slashsuite/smokeslash-workspaces";
import {
  captureService,
  encodeRequest,
  MemoryCaptureStore,
  type Provider,
  type Target,
} from "@slashsuite/smokeslash-capture";
import { gmailProvider } from "../src/index.ts";

export const route = { provider: "gmail", operation: "send" };
export const target: Target = {
  application: "app",
  tenant: "one",
  scope: { kind: "smoke", workspaceId: "box", runId: "run" },
};

const fixedNow = () => 1;

export async function setupGmailCapture(provider: Provider = gmailProvider) {
  const spaces = new MemoryStore(fixedNow);
  const store = new MemoryCaptureStore(spaces, fixedNow);
  const key = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
  const options = {
    now: fixedNow,
    store: spaces,
    replay: spaces,
    keys: { key: () => key },
    identity: {
      authorize: ({ actor }: { actor: string }) =>
        actor === "admin" ? ["inspect", "reveal"] : [actor],
    },
  };
  const workspaces = service({ ...options, application: target.application, name: "capture" });
  const sender = service({ ...options, application: target.application, name: "sender" });
  const api = captureService({
    workspaces,
    now: fixedNow,
    store,
    providers: [provider],
    issuers: ["sender"],
    inspectors: ["inspect"],
    revealers: ["reveal"],
    retentionMs: 60_000,
  });
  function create(t: Target) {
    spaces.create(t, t.scope.kind === "smoke" ? fixedNow() + 200_000 : undefined);
    for (const actor of ["admin", "inspect", "reveal"]) spaces.membership(t, actor, true);
  }
  create(target);
  const request = { ...target, sessionId: "session", requestId: "request", actor: "admin" };
  const inspector = await workspaces.enter(request);
  const source = await sender.enter(request);
  async function sign(
    body: unknown,
    opts: { idempotencyKey?: string; resource?: string; context?: Context } = {},
  ) {
    const payload = encodeRequest({
      body,
      ...(opts.idempotencyKey !== undefined && { idempotencyKey: opts.idempotencyKey }),
      ...(opts.resource !== undefined && { resource: opts.resource }),
    });
    const envelope = await sender.send(opts.context ?? source, {
      audience: "capture",
      operation: "gmail.send",
      payload,
      keyId: "key",
      messageId: crypto.randomUUID(),
    });
    return { ...route, issuer: "sender", payload, envelope };
  }
  return { api, sign, inspector, sender, workspaces, request, create };
}

export function toBase64Url(input: string | Uint8Array): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  return Buffer.from(bytes)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function buildRawEmail(lines: readonly string[], body = ""): string {
  return `${lines.join("\r\n")}\r\n\r\n${body}`;
}

export const syntheticEmails = {
  plainWithLink(): string {
    return toBase64Url(
      buildRawEmail(
        [
          "From: Sender <sender@example.invalid>",
          "To: Alice Example <Alice@example.invalid>",
          "Subject: Smoke test invite",
          "Content-Type: text/plain; charset=utf-8",
        ],
        "Join at https://example.invalid/invite?token=secret-123.",
      ),
    );
  },

  multiRecipientFolded(): string {
    return toBase64Url(
      buildRawEmail(
        [
          'To: "One, Alice" <ALICE@example.invalid>, bob@example.invalid',
          "Cc: Carol <carol@example.invalid>,",
          "  alice@example.invalid",
          "Bcc: dave@example.invalid",
          "Subject: Quarterly",
          "  update",
        ],
        "Hello team.",
      ),
    );
  },

  quotedPrintable(): string {
    return toBase64Url(
      buildRawEmail(
        [
          "To: qp@example.invalid",
          "Subject: Encoded",
          "Content-Type: text/plain; charset=utf-8",
          "Content-Transfer-Encoding: quoted-printable",
        ],
        "Hello=20world=\r\n=21 Visit https://example.invalid/qp",
      ),
    );
  },

  base64Body(): string {
    const body = Buffer.from("Base64 body content", "utf8").toString("base64");
    return toBase64Url(
      buildRawEmail(
        [
          "To: b64@example.invalid",
          "Content-Type: text/plain; charset=utf-8",
          "Content-Transfer-Encoding: base64",
        ],
        body,
      ),
    );
  },

  multipartMixedWithAttachment(attachmentText: string): string {
    const boundary = "smokeslash-boundary-001";
    const attachmentB64 = Buffer.from(attachmentText, "utf8").toString("base64");
    const raw = [
      "To: ops@example.invalid",
      "Subject: Report attached",
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      "Content-Type: multipart/alternative; boundary=alt-boundary-002",
      "",
      "--alt-boundary-002",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Plain summary https://example.invalid/report",
      "--alt-boundary-002",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<p>HTML summary</p>",
      "--alt-boundary-002--",
      `--${boundary}`,
      'Content-Type: text/csv; name="metrics.csv"',
      'Content-Disposition: attachment; filename="metrics.csv"',
      "Content-Transfer-Encoding: base64",
      "",
      attachmentB64,
      `--${boundary}--`,
    ].join("\r\n");
    return toBase64Url(raw);
  },

  htmlOnly(): string {
    return toBase64Url(
      buildRawEmail(
        ["To: html@example.invalid", "Content-Type: text/html; charset=utf-8"],
        "<p>Check https://example.invalid/html</p>",
      ),
    );
  },
};
