import { Caption, Card, Prose, Stack, Text } from "@slashsuite/ui-react";
import { useEffect, useState, type ReactNode } from "react";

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
  const deadline = state.mode === "test" ? state.expiresAt : undefined;
  const now = state.mode === "test" ? state.serverNow : 0;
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
  const expired = useExpired(state);
  const test = state.mode === "test" && !expired ? state : undefined;
  const visibleDetails = test ? details : undefined;
  return (
    <div
      role="status"
      aria-label="Environment mode"
      data-testid="environment-mode"
      data-mode={expired ? "unknown" : state.mode}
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
  return placement(state, className);
}

export function EnvironmentMode({
  state,
  className,
  menu,
}: Placement & { state: Environment; menu?: ReactNode }) {
  const invalid =
    state?.mode === "test" &&
    (typeof state.name !== "string" ||
      !state.name.trim() ||
      typeof state.delivery !== "string" ||
      !Object.hasOwn(labels, state.delivery));
  return (
    <Stack gap="sm">
      {invalid
        ? placement({ mode: "unknown" }, className)
        : placement(state, className, state?.mode === "test" ? state : undefined)}
      {menu}
    </Stack>
  );
}
