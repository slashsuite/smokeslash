import {
  captureService,
  encodeRequest,
  MemoryCaptureStore,
  type Provider,
} from "@slashsuite/smokeslash-capture";
import { inspect } from "@slashsuite/smokeslash-capture-ui/inspection";
import { MemoryStore, service } from "@slashsuite/smokeslash-workspaces";

const target = { application: "harbour", scope: { kind: "uat", workspaceId: "pier" } } as const;
const response = { status: 200, body: { token: "provider-only-93" } };
const mail: Provider = {
  name: "gmail",
  operations: ["send"],
  refusal: { status: 400, body: null },
  handle: () => ({
    accepted: true,
    response,
    message: {
      recipients: ["crew@example.invalid", "www.private.invalid/recipient"],
      content:
        "https://first.invalid/dock-41 and https://second.invalid/pier-72 www.private.invalid/body",
      attachments: [
        {
          name: "www.private.invalid/file",
          mediaType: "text/plain",
          size: 5,
          sha256: "private-digest",
        },
      ],
    },
  }),
};
const calendar: Provider = {
  ...mail,
  name: "calendar",
  operations: ["create"],
  handle: () => ({
    accepted: true,
    response,
    message: { recipients: [], content: "Meeting", attachments: [] },
  }),
};

export async function fixture() {
  const spaces = new MemoryStore();
  const actor = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const version = crypto.randomUUID();
  const expiresAt = Date.now() + 1800000;
  let active = true;
  spaces.create(target);
  spaces.membership(target, actor, true);
  const key = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
  const options = {
    application: target.application,
    store: spaces,
    replay: spaces,
    keys: { key: () => key },
    identity: {
      authorize: () => (active && Date.now() < expiresAt ? ["inspect", "reveal"] : null),
    },
  };
  const sender = service({ ...options, name: "sender" });
  const workspaces = service({ ...options, name: "capture" });
  const api = captureService({
    workspaces,
    store: new MemoryCaptureStore(spaces),
    providers: [mail, calendar],
    issuers: ["sender"],
    inspectors: ["inspect"],
    revealers: ["reveal"],
    retentionMs: 900000,
  });
  const request = { ...target, actor, sessionId };
  async function deliver(
    provider: string,
    operation: string,
    requestId: string,
    idempotencyKey: string,
  ) {
    const context = await sender.enter({ ...request, requestId });
    const payload = encodeRequest({ body: "intake-only-64", idempotencyKey });
    const envelope = await sender.send(context, {
      audience: "capture",
      operation: provider + "." + operation,
      payload,
      keyId: "local",
      messageId: crypto.randomUUID(),
    });
    await api.accept({ issuer: "sender", provider, operation, envelope, payload });
  }
  await deliver("gmail", "send", "dock-7", "notice-7");
  await deliver("calendar", "create", "visit-8", "event-8");
  const resolve = async () => ({
    version,
    expiresAt,
    workspace: "Pier rehearsal",
    context: await workspaces.enter({ ...request, requestId: crypto.randomUUID() }),
    check: workspaces.check,
  });
  return {
    expiresAt,
    revoke: () => {
      active = false;
      spaces.membership(target, actor, false);
    },
    run: (input: unknown) => inspect({ api, resolve }, input),
  };
}
