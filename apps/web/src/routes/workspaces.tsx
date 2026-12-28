import {
  AppShell,
  Button,
  Dialog,
  ListLayout,
  Select,
  Stack,
  SectionHeading,
} from "@slashsuite/ui-react";
import {
  EnvironmentMode,
  PublicEnvironmentMode,
  type Environment,
} from "@slashsuite/smokeslash-workspaces-ui";
import { createFileRoute, useHydrated } from "@tanstack/react-router";
import { useState } from "react";

export const Route = createFileRoute("/workspaces")({
  validateSearch: (search) => (search["public"] === true ? { public: true } : {}),
  component: Workspaces,
});

const rehearsal = {
  mode: "test",
  kind: "uat",
  serverNow: 0,
  expiresAt: 2592000000,
  name: "Harbour restoration · " + "NorthWestBreakwater".repeat(8),
  delivery: "captured",
} as const;
function Workspaces() {
  const hydrated = useHydrated();
  const { public: publicPage } = Route.useSearch();
  const [choice, choose] = useState("uat");
  const [opened, setOpened] = useState<number>();
  const [started, setStarted] = useState(0);
  const state = sample(choice);
  return (
    <AppShell>
      <ListLayout title="Harbour maintenance">
        {publicPage ? (
          <PublicEnvironmentMode state={{ mode: "test", kind: "uat", serverNow: 0 }} />
        ) : (
          <Stack>
            <SectionHeading>Fixed service</SectionHeading>
            <EnvironmentMode state={{ mode: "live" }} />
            <SectionHeading>Inspection workspace</SectionHeading>
            <EnvironmentMode
              state={state}
              menu={
                <Select
                  // Mount at full contrast instead of fading from disabled opacity.
                  key={hydrated ? "ready" : "pending"}
                  disabled={!hydrated}
                  aria-label="Workspace"
                  value={choice}
                  onChange={(event) => {
                    setStarted(Math.floor(performance.now()));
                    choose(event.target.value);
                  }}
                  items={[
                    { value: "uat", label: "Rehearsal" },
                    { value: "smoke", label: "Short smoke test" },
                    { value: "live", label: "Live" },
                    { value: "unknown", label: "Unavailable" },
                  ]}
                />
              }
            />
            <Button busy={!hydrated} onClick={() => setOpened(Math.floor(performance.now()))}>
              Review inspection
            </Button>
            {opened !== undefined && (
              <Dialog title="Inspection summary" onClose={() => setOpened(undefined)}>
                <EnvironmentMode
                  state={state.mode === "test" ? { ...state, serverNow: opened - started } : state}
                />
              </Dialog>
            )}
          </Stack>
        )}
      </ListLayout>
    </AppShell>
  );
}

function sample(choice: string): Environment {
  if (choice === "uat") return rehearsal;
  if (choice === "smoke")
    return {
      mode: "test",
      kind: "smoke",
      serverNow: 0,
      expiresAt: 3000,
      name: "Pier inspection",
      delivery: "unverified",
    };
  return { mode: choice === "live" ? "live" : "unknown" };
}
