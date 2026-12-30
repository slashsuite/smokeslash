import {
  Button,
  ButtonGroup,
  Card,
  Field,
  FormGrid,
  Input,
  ListRow,
  Stack,
  Text,
  Caption,
  Pill,
} from "@slashsuite/ui-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Detail, type Post } from "./detail";
import { listing, type Listing, type Query } from "./inspection";

type Search = Extract<Query, { action: "list" }>;
type Page = { data: Listing; until: number; search: Search };
type View = Page | "loading" | "signedOut" | "denied" | "expired" | "error";
const initial = { action: "list", filters: {} } as const;

function failure(status: number): View {
  if (status === 401) return "signedOut";
  if (status === 403) return "denied";
  if (status === 410 || status === 409) return "expired";
  return "error";
}

async function read(post: Post, search: Search): Promise<View> {
  const started = Date.now();
  const response = await post(search);
  if (!response.ok) return failure(response.status);
  const data = listing.parse(await response.json());
  const until = started + data.remainingMs;
  if (until <= Date.now() || (search.version && search.version !== data.version)) return "expired";
  return { data, until, search: { ...search, version: data.version } };
}

function useRefresh(
  view: View,
  pending: boolean,
  clear: (next: View) => void,
  load: (search: Search, quietly: boolean) => Promise<void>,
) {
  useEffect(() => {
    if (typeof view === "string") return undefined;
    const expiry = setTimeout(() => clear("expired"), Math.max(0, view.until - Date.now()));
    const poll = pending ? undefined : setTimeout(() => void load(view.search, true), 5000);
    return () => {
      clearTimeout(expiry);
      clearTimeout(poll);
    };
  }, [view, clear, load, pending]);
}

function useViewer(post: Post) {
  const [view, setView] = useState<View>("loading");
  const [pending, setPending] = useState(false);
  const [selected, select] = useState<string>();
  const generation = useRef(0);
  const changing = useRef(false);
  const channel = useRef<BroadcastChannel | null>(null);
  const clear = useCallback((next: View) => {
    generation.current++;
    select(undefined);
    setPending(false);
    setView(next);
  }, []);
  const load = useCallback(
    async (search: Search = initial, quietly = false) => {
      const request = ++generation.current;
      if (!quietly) {
        select(undefined);
        setPending(true);
      }
      const next = await read(post, search).catch(() => "error" as const);
      if (generation.current !== request) return;
      if (typeof next === "string") clear(next);
      else {
        setPending(false);
        setView(next);
      }
    },
    [post, clear],
  );

  useEffect(() => {
    const events = new BroadcastChannel("capture-session");
    channel.current = events;
    function reset() {
      clear("loading");
      if (!document.hidden && !changing.current) void load();
    }
    function hide() {
      clear("loading");
    }
    events.addEventListener("message", reset);
    document.addEventListener("visibilitychange", reset);
    window.addEventListener("focus", reset);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", reset);
    function cancel() {
      generation.current++;
      channel.current = null;
      changing.current = false;
    }
    reset();
    return () => {
      cancel();
      events.close();
      document.removeEventListener("visibilitychange", reset);
      window.removeEventListener("focus", reset);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", reset);
    };
  }, [clear, load]);

  useRefresh(view, pending, clear, load);

  async function session(action: "login" | "logout") {
    const events = channel.current;
    if (!events || changing.current) return;
    changing.current = true;
    clear("loading");
    const result = await post({ action }).catch(() => undefined);
    if (events !== channel.current) return;
    changing.current = false;
    channel.current?.postMessage("refresh");
    if (document.hidden) return;
    if (result?.ok) await load();
    else clear(failure(result?.status ?? 500));
  }
  return { view, selected, select, pending, clear, load, session };
}

const labels = {
  provider: "Provider",
  operation: "Operation",
  requestId: "Request ID",
  idempotencyKey: "Idempotency key",
};
function Filters({
  apply,
  pending,
}: {
  apply: (filters: Search["filters"]) => void;
  pending: boolean;
}) {
  return (
    <Stack
      as="form"
      method="post"
      aria-label="Exact filters"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const filters = Object.fromEntries([...form].filter(([, value]) => value !== ""));
        apply(filters);
      }}
    >
      <FormGrid>
        {Object.entries(labels).map(([name, label]) => (
          <Field label={label} key={name}>
            <Input name={name} maxLength={256} spellCheck={false} autoCapitalize="none" />
          </Field>
        ))}
      </FormGrid>
      <ButtonGroup>
        <Button type="submit" busy={pending}>
          Find captures
        </Button>
        <Button variant="ghost" type="reset" onClick={() => apply({})}>
          Clear filters
        </Button>
      </ButtonGroup>
    </Stack>
  );
}

export function CaptureViewer({ post }: { post: Post }) {
  const { view, selected, select, pending, clear, load, session } = useViewer(post);
  if (view === "loading") return <Text>Checking access...</Text>;
  if (view === "signedOut")
    return (
      <Stack align="start">
        <Text>Signed out</Text>
        <Button onClick={() => void session("login")}>Start local example</Button>
      </Stack>
    );
  if (typeof view === "string")
    return (
      <Stack align="start">
        {view === "denied" && <Text>Access denied</Text>}
        {view === "expired" && <Text>Capture or session expired</Text>}
        {view === "error" && <Text>Unable to load captures</Text>}
        <Button onClick={() => void load()}>Recheck access</Button>
      </Stack>
    );
  const { records, workspace, version } = view.data;
  const current = records.find((row) => row.id === selected);
  return (
    <Stack key={version}>
      <Card title={workspace} status={<Pill tone="warn">Test workspace</Pill>}>
        <Stack>
          <Filters
            pending={pending}
            apply={(filters) => void load({ action: "list", filters, version })}
          />
          <Button variant="outline" onClick={() => void session("logout")}>
            Sign out
          </Button>
        </Stack>
      </Card>
      <Results records={records} pending={pending} select={select} />
      {current && (
        <Detail
          key={current.id}
          version={version}
          row={current}
          post={post}
          close={() => select(undefined)}
          invalidate={(status) => clear(failure(status))}
        />
      )}
    </Stack>
  );
}

function Results({
  records,
  pending,
  select,
}: {
  records: Listing["records"];
  pending: boolean;
  select: (id: string) => void;
}) {
  return (
    <>
      <div role="status">
        {pending && <Text>Finding captures...</Text>}
        {!pending && (
          <Text>
            {records.length ? `Captures found · ${records.length}` : "No matching captures"}
          </Text>
        )}
      </div>
      {!pending && records.length > 0 && (
        <Card flush>
          <Stack divided>
            {records.map((row) => (
              <ListRow
                key={row.id}
                onClick={() => select(row.id)}
                trailing={<Pill tone="neutral">{row.outcome}</Pill>}
              >
                <Text strong breakWords>
                  {row.provider} · {row.operation}
                </Text>
                <Caption>
                  {new Date(row.at).toISOString()} · Attempt {row.attempt}
                </Caption>
              </ListRow>
            ))}
          </Stack>
        </Card>
      )}
    </>
  );
}
