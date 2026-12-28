import { MemoryStore, service } from "@slashsuite/smokeslash-workspaces";
import {
  captureService,
  MemoryCaptureStore,
  type Provider,
  type Target,
} from "@slashsuite/smokeslash-capture";
export async function captureHarness(
  target: Target,
  providers: readonly Provider[],
  now: () => number,
) {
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
  const workspaces = service({ ...options, application: target.application, name: "capture" });
  const sender = service({ ...options, application: target.application, name: "sender" });
  const api = captureService({
    workspaces,
    now,
    store,
    providers,
    issuers: ["sender"],
    inspectors: ["inspect"],
    revealers: ["reveal"],
    retentionMs: 60_000,
  });
  function create(t: Target) {
    spaces.create(t, t.scope.kind === "smoke" ? now() + 200_000 : undefined);
    for (const actor of ["admin", "inspect", "reveal"]) spaces.membership(t, actor, true);
  }
  create(target);
  return { api, store, sender, workspaces, create };
}
