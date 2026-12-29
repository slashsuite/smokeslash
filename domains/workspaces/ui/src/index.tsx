import { Caption, Card, ConfirmDialog, Menu, Prose, Stack, Text } from "@slashsuite/ui-react";
import {
  createContext,
  useId,
  useRef,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

type Test = { mode: "test"; serverNow: number } & (
  | { kind: "uat"; expiresAt?: number }
  | { kind: "smoke"; expiresAt: number }
);
type Other = { mode: "live" } | { mode: "unknown" };
export type PublicEnvironment = Other | Test;
const labels = {
  captured: "Messages captured",
  real: "Real delivery",
  unverified: "Delivery not verified",
};
type Details = { name: string; delivery: keyof typeof labels };
export type Environment = Other | (Test & Details);
type Placement = { className?: string | undefined };

function timestamp(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validTest(state: Test) {
  return (
    timestamp(state.serverNow) &&
    (state.kind === "uat" || state.kind === "smoke") &&
    (state.expiresAt === undefined
      ? state.kind === "uat"
      : timestamp(state.expiresAt) && state.expiresAt > state.serverNow)
  );
}

function useExpired(state: PublicEnvironment) {
  const test = state?.mode === "test" && validTest(state) ? state : undefined;
  const deadline = test?.expiresAt;
  const now = test?.serverNow ?? 0;
  const [expired, setExpired] = useState(false);
  const snapshot = `${now}:${deadline}`;
  const [previous, setPrevious] = useState(snapshot);
  if (previous !== snapshot) {
    setPrevious(snapshot);
    setExpired(false);
  }
  useEffect(() => {
    if (deadline === undefined) return undefined;
    let timer: ReturnType<typeof setTimeout>;
    function schedule(remaining: number) {
      const chunk = Math.min(remaining, 2147483647);
      timer = setTimeout(() => {
        if (remaining > chunk) schedule(remaining - chunk);
        else setExpired(true);
      }, chunk);
    }
    schedule(deadline - now);
    return () => clearTimeout(timer);
  }, [deadline, now]);

  return expired;
}
function Status({
  state,
  details,
  className,
}: Placement & { state: PublicEnvironment; details?: Details | undefined }) {
  const test = state.mode === "test" ? state : undefined;
  const visibleDetails = test ? details : undefined;
  return (
    <div
      role="status"
      aria-label="Environment mode"
      data-testid="environment-mode"
      data-mode={state.mode}
      data-kind={test?.kind}
      data-delivery={visibleDetails?.delivery}
      className={className}
    >
      {state.mode === "live" ? (
        <Caption>Live</Caption>
      ) : (
        <Card tone="warn">
          <Stack gap="xs">
            <Prose>
              <Text strong>
                {test
                  ? `TEST MODE · ${test.kind.toUpperCase()}`
                  : "Environment unknown · Access not verified"}
              </Text>
            </Prose>
            {visibleDetails && (
              <>
                <Prose>
                  <Text lines={1} title={visibleDetails.name}>
                    <bdi>{visibleDetails.name}</bdi>
                  </Text>
                </Prose>
                <Caption>{labels[visibleDetails.delivery]}</Caption>
              </>
            )}
          </Stack>
        </Card>
      )}
    </div>
  );
}

function placement(state: PublicEnvironment, className?: string, details?: Details) {
  if (state?.mode === "test" && validTest(state)) {
    return <Status state={state} details={details} className={className} />;
  }
  return (
    <Status state={{ mode: state?.mode === "live" ? "live" : "unknown" }} className={className} />
  );
}

export function PublicEnvironmentMode({
  state,
  className,
}: Placement & { state: PublicEnvironment }) {
  return placement(useExpired(state) ? unknownMode : state, className);
}

const unknownMode = { mode: "unknown" } as const;
const standalone = Symbol("standalone");
const placementState = createContext<Environment | typeof standalone>(standalone);

function validDelivery(value: unknown) {
  return typeof value === "string" && Object.hasOwn(labels, value);
}

export function EnvironmentMode({
  state,
  className,
  menu,
}: Placement & { state: Environment; menu?: ReactNode }) {
  const expired = useExpired(state);
  const invalid =
    state?.mode === "test" &&
    (typeof state.name !== "string" || !state.name.trim() || !validDelivery(state.delivery));
  const verified = invalid || expired ? unknownMode : state;
  return (
    <Stack gap="sm">
      {placement(verified, className, verified?.mode === "test" ? verified : undefined)}
      <placementState.Provider value={verified}>{menu}</placementState.Provider>
    </Stack>
  );
}

export type WorkspaceScope = { kind: "live" } | { kind: "uat"; workspaceId: string };
export type WorkspaceChoice = { kind: "live" } | { kind: "uat"; workspaceId: string; name: string };
export type WorkspaceSession = {
  state: Environment;
  scope: WorkspaceScope;
  choices: readonly WorkspaceChoice[];
  switchTo(scope: WorkspaceScope): Promise<void>;
};

function choiceName(choice: WorkspaceChoice) {
  return choice.kind === "live" ? "Live" : choice.name;
}
function sameScope(a: WorkspaceScope, b: WorkspaceScope) {
  return a.kind === "live"
    ? b.kind === "live"
    : b.kind === "uat" && a.workspaceId === b.workspaceId;
}

function matches(state: Environment, current: WorkspaceChoice) {
  if (state.mode === "live") return current.kind === "live";
  return (
    state.mode === "test" &&
    state.kind === "uat" &&
    validTest(state) &&
    validDelivery(state.delivery) &&
    current.kind === "uat" &&
    current.name === state.name
  );
}
function interactive(c: WorkspaceChoice) {
  return (
    c?.kind === "live" ||
    (c?.kind === "uat" &&
      typeof c.name === "string" &&
      c.name.trim() &&
      typeof c.workspaceId === "string" &&
      c.workspaceId.trim())
  );
}
function optionsFor(choices: readonly WorkspaceChoice[]) {
  const list = choices;
  if (!Array.isArray(choices)) return [];
  return list.filter(interactive);
}
type MenuProps = { session: WorkspaceSession; unsaved?: boolean };
export function WorkspaceMenu(props: MenuProps) {
  const { state, scope, choices } = props.session;
  const parent = useContext(placementState);
  const expired = useExpired(parent === standalone ? state : unknownMode);
  if (!state || !scope) return null;
  const options = optionsFor(choices);
  const current = options.find((c) => sameScope(c, scope));
  if (
    (parent !== standalone && parent !== state) ||
    expired ||
    !current ||
    !matches(state, current) ||
    !options.some((c) => !sameScope(c, scope))
  )
    return null;
  return <Actions {...props} current={current} options={options} />;
}

function Actions({
  session,
  unsaved,
  current,
  options,
}: MenuProps & { current: WorkspaceChoice; options: WorkspaceChoice[] }) {
  const { scope, state } = session;
  const triggerId = useId();
  const locked = useRef<Environment>(undefined);
  const [selected, select] = useState<WorkspaceChoice>();
  const [submitted, submit] = useState<Environment>();
  const [failure, fail] = useState<Environment>();
  if (failure === state) return <Prose>Switch not verified. Recheck your session.</Prose>;
  if (submitted === state) return null;
  function item(choice: WorkspaceChoice) {
    const active = sameScope(choice, scope);
    return {
      label: choiceName(choice) + (active ? " (current)" : ""),
      icon: active ? ("check" as const) : undefined,
      onClick: () => {
        if (!active) select(choice);
      },
    };
  }
  const target =
    selected && !sameScope(selected, scope)
      ? options.find((choice) => sameScope(choice, selected))
      : undefined;
  return (
    <>
      <Menu
        id={triggerId}
        trigger="button"
        label={`Workspace: ${choiceName(current)}`}
        items={[item(current), ...options.filter((c) => !sameScope(c, scope)).map(item)]}
      />
      {target && (
        <ConfirmDialog
          title={`Switch to ${choiceName(target)}?`}
          description={
            <>
              {target.kind === "live"
                ? "Changes will affect live records and messages may be sent."
                : "You will work with test records. No records will be copied."}
              {unsaved && " Unsaved changes will be discarded."}
              {" Any unsaved changes in other tabs for this session will be discarded."}
            </>
          }
          confirm={target.kind === "live" ? "Switch to Live" : "Switch workspace"}
          onClose={() => {
            select(undefined);
            document.getElementById(triggerId)?.focus();
          }}
          onConfirm={async () => {
            if (locked.current === state) return;
            locked.current = state;
            select(undefined);
            submit(state);
            try {
              await session.switchTo(
                target.kind === "live"
                  ? { kind: "live" }
                  : { kind: "uat", workspaceId: target.workspaceId },
              );
            } catch {
              fail(state);
            }
          }}
        />
      )}
    </>
  );
}
