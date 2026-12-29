import { Button, Field, Input, Prose, SectionHeading, Stack } from "@slashsuite/ui-react";
import {
  EnvironmentMode,
  WorkspaceMenu,
  type WorkspaceSession,
  type WorkspaceScope,
} from "@slashsuite/smokeslash-workspaces-ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";

type Snapshot = Omit<WorkspaceSession, "switchTo"> & {
  form: string;
  records: { id: number; text: string }[];
  report: number;
  receipts: string[];
  provider: string;
};
type Mutation = { form: string; action: "save" | "switch"; data: string | WorkspaceScope };
type View = Snapshot | "pending" | "offline" | "signedOut" | "unavailable";
function snapshot(value: unknown): value is Snapshot {
  if (!value || typeof value !== "object" || !("state" in value) || !("scope" in value))
    return false;
  const { state, scope } = value;
  return (
    validData(value) &&
    validScope(state, scope) &&
    "receipts" in value &&
    Array.isArray(value.receipts)
  );
}
function validScope(state: unknown, scope: unknown) {
  if (
    !state ||
    typeof state !== "object" ||
    !("mode" in state) ||
    !scope ||
    typeof scope !== "object" ||
    !("kind" in scope)
  )
    return false;
  if (state.mode === "live") return scope.kind === "live";
  return state.mode === "test" && scope.kind === "uat" && validTest(state);
}
function validTest(state: object) {
  return (
    "name" in state &&
    state.name === "Pier rehearsal" &&
    "delivery" in state &&
    state.delivery === "captured" &&
    "kind" in state &&
    state.kind === "uat" &&
    "serverNow" in state &&
    Number.isSafeInteger(state.serverNow)
  );
}
function validData(data: object) {
  return (
    "form" in data &&
    typeof data.form === "string" &&
    "records" in data &&
    Array.isArray(data.records) &&
    "report" in data &&
    data.report === data.records.length &&
    "choices" in data &&
    Array.isArray(data.choices) &&
    "provider" in data &&
    typeof data.provider === "string"
  );
}
function request(action: string, mutation?: Mutation) {
  return fetch("/__inspection/" + action, {
    method: "POST",
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
    headers: { "X-Inspection": "staff", ...(mutation ? { "If-Match": mutation.form } : {}) },
    body: JSON.stringify(mutation?.data),
  });
}
async function read(action: string): Promise<View> {
  const result = await request(action);
  if (result.status === 404) return "unavailable";
  if (!result.ok) return "offline";
  const data: unknown = await result.json();
  if (snapshot(data)) return data;
  return data && typeof data === "object" && "signedOut" in data ? "signedOut" : "offline";
}

function onReturn(check: () => void) {
  function resume() {
    if (document.visibilityState === "visible") check();
  }
  function restore(event: PageTransitionEvent) {
    if (event.persisted) check();
  }
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("focus", resume);
  window.addEventListener("pageshow", restore);
  window.addEventListener("popstate", check);
  return () => {
    document.removeEventListener("visibilitychange", resume);
    window.removeEventListener("focus", resume);
    window.removeEventListener("pageshow", restore);
    window.removeEventListener("popstate", check);
  };
}
function useInspections() {
  const [view, show] = useState<View>("pending");
  const [draft, edit] = useState<{ form: string; text: string }>();
  const [failed, fail] = useState(false);
  const generation = useRef(0);
  const channel = useRef<BroadcastChannel | null>(null);
  const busy = useRef(false);
  const navigate = useNavigate();
  const previous = useRef<string>(undefined);
  const notified = useRef(false);
  const refresh = useCallback(
    async (action = "current") => {
      if (action === "login") fail(false);
      const ticket = ++generation.current;
      show("pending");
      const next = await read(action).catch(() => "offline" as const);
      if (ticket !== generation.current) return;
      if (typeof next === "object") {
        if (notified.current || (previous.current && previous.current !== next.form)) {
          await navigate({ to: "/workspaces", replace: true });
          if (ticket !== generation.current) return;
        }
        notified.current = false;
        previous.current = next.form;
        edit((old) => (old?.form === next.form ? old : undefined));
      } else if (next === "signedOut") edit(undefined);
      show(next);
    },
    [navigate],
  );
  useEffect(() => {
    const events = new BroadcastChannel("inspections");
    channel.current = events;
    function check() {
      if (!busy.current) void refresh();
    }
    function invalidate() {
      generation.current++;
    }
    events.addEventListener("message", () => {
      notified.current = true;
      check();
    });
    const unsubscribe = onReturn(check);
    check();
    return () => {
      invalidate();
      events.close();
      channel.current = null;
      unsubscribe();
    };
  }, [refresh]);
  async function mutate(change: Mutation) {
    if (busy.current || typeof view === "string" || view.form !== change.form) return;
    busy.current = true;
    generation.current++;
    show("pending");
    fail(false);
    try {
      const response = await request(change.action, change);
      fail(response.status !== 204);
      if (response.status === 204 && change.action === "save") edit(undefined);
    } catch {
      fail(true);
    }
    if (change.action === "switch") {
      channel.current?.postMessage("refresh");
      notified.current = true;
    }
    busy.current = false;
    await refresh();
  }
  return { view, refresh, failed, mutate, draft, edit };
}
export function Inspections() {
  const { view, refresh, failed, mutate, draft, edit } = useInspections();
  if (view === "unavailable") return null;
  return (
    <Stack>
      <SectionHeading>Staff inspections</SectionHeading>
      {failed && (
        <Prose>Request not confirmed. Check the refreshed records before continuing.</Prose>
      )}
      {view === "signedOut" && <SignIn failed={failed} start={() => void refresh("login")} />}
      {view === "pending" && <Prose>Checking workspace...</Prose>}
      {view === "offline" && (
        <>
          <EnvironmentMode state={{ mode: "unknown" }} />
          <Prose>Sign in again or check your connection.</Prose>
          <Button onClick={() => void refresh()}>Recheck session</Button>
        </>
      )}
      {typeof view === "object" && (
        <Records
          key={view.form}
          view={view}
          mutate={mutate}
          draft={draft?.text ?? ""}
          edit={(text) => edit({ form: view.form, text })}
        />
      )}
    </Stack>
  );
}

function Records({
  view,
  mutate,
  draft,
  edit,
}: {
  draft: string;
  edit: (text: string) => void;
  view: Snapshot;
  mutate: (change: Mutation) => Promise<void>;
}) {
  const [selected, select] = useState<number>();
  const { form, records } = view;
  const session: WorkspaceSession = {
    ...view,
    switchTo: (data) => mutate({ form, action: "switch", data }),
  };
  return (
    <Stack>
      <EnvironmentMode
        state={view.state}
        menu={<WorkspaceMenu session={session} unsaved={!!draft} />}
      />
      <Prose>
        Inspection report: {view.report} · {view.provider}
      </Prose>
      {records.map((record) => (
        <Button variant="outline" key={record.id} onClick={() => select(record.id)}>
          {record.text}
        </Button>
      ))}
      {view.receipts.length > 0 && <Prose>{view.receipts.join(" · ")}</Prose>}
      {selected !== undefined && <Prose>Selected inspection: {records[selected]?.text}</Prose>}
      <Field label="Inspection note">
        <Input value={draft} onChange={(event) => edit(event.target.value)} />
      </Field>
      <Button
        disabled={!draft.trim()}
        onClick={() => void mutate({ form, action: "save", data: draft })}
      >
        Save inspection
      </Button>
    </Stack>
  );
}

function SignIn({ failed, start }: { failed: boolean; start: () => void }) {
  return (
    <>
      {failed && <EnvironmentMode state={{ mode: "unknown" }} />}
      <Button onClick={start}>{failed ? "Sign in as new staff" : "Start staff example"}</Button>
    </>
  );
}
