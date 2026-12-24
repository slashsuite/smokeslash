import assert from "node:assert/strict";
import { MemoryStore, service, type Scope } from "@slashsuite/smokeslash-workspaces";

const store = new MemoryStore();
const app = { application: "notes", tenant: "garden" };
const shared = { ...app, scope: { kind: "uat", workspaceId: "planning" } } as const;
const smoke = { ...app, scope: { kind: "smoke", workspaceId: "checks", runId: "first" } } as const;
store.create(shared);
store.create(smoke, Date.now() + 60000);
store.membership(shared, "Rae", true);
store.membership(shared, "Jo", true);
store.membership(smoke, "Rae", true);
const sessions = new Map<string, string>();
const notes = service({
  ...app,
  name: "editor",
  store,
  replay: store,
  keys: {
    key() {
      throw new Error("local only");
    },
  },
  identity: { authorize: (r) => (sessions.get(r.sessionId) === r.actor ? ["editor"] : null) },
});
function login(actor: string, scope: Scope) {
  const sessionId = crypto.randomUUID();
  sessions.set(sessionId, actor);
  return notes.enter({ ...app, actor, scope, sessionId, requestId: crypto.randomUUID() });
}
const live = { kind: "live" } as const;
const [rae, jo, publicNotes, check] = await Promise.all([
  login("Rae", shared.scope),
  login("Jo", shared.scope),
  login("Jo", live),
  login("Rae", smoke.scope),
]);
await Promise.all([
  notes.write(rae, "Plant mint"),
  notes.write(publicNotes, "Garden open"),
  notes.write(check, "Probe"),
]);
assert.deepEqual(await notes.list(jo), ["Plant mint"]);
await notes.write(jo, "Use a pot");
sessions.delete(rae.sessionId);
sessions.delete(jo.sessionId);
await Promise.all(
  ["Rae", "Jo"].map(async (actor) => {
    assert.deepEqual(await notes.list(await login(actor, shared.scope)), [
      "Plant mint",
      "Use a pot",
    ]);
  }),
);
assert.deepEqual(await notes.list(publicNotes), ["Garden open"]);
assert.deepEqual(await notes.list(check), ["Probe"]);
process.stdout.write(
  "Both editors returned to shared notes. Live and smoke notes stayed separate.\n",
);
