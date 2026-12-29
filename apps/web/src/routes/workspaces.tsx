import { AppShell, Button, Dialog, ListLayout, Stack, SectionHeading } from "@slashsuite/ui-react";
import { EnvironmentMode, PublicEnvironmentMode } from "@slashsuite/smokeslash-workspaces-ui";
import { createFileRoute, useHydrated } from "@tanstack/react-router";
import { Inspections } from "../inspections";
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
  const [opened, setOpened] = useState<number>();
  return (
    <AppShell>
      <ListLayout title="Harbour maintenance">
        {publicPage ? (
          <PublicEnvironmentMode state={{ mode: "test", kind: "uat", serverNow: 0 }} />
        ) : (
          <Stack>
            <SectionHeading>Fixed service</SectionHeading>
            <EnvironmentMode state={{ mode: "live" }} />
            <SectionHeading>Fixed rehearsal</SectionHeading>
            <EnvironmentMode state={rehearsal} />
            <Button busy={!hydrated} onClick={() => setOpened(Math.floor(performance.now()))}>
              Review inspection
            </Button>
            {opened !== undefined && (
              <Dialog title="Inspection summary" onClose={() => setOpened(undefined)}>
                <EnvironmentMode state={{ ...rehearsal, serverNow: opened }} />
              </Dialog>
            )}
            {hydrated && ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname) && (
              <Inspections />
            )}
          </Stack>
        )}
      </ListLayout>
    </AppShell>
  );
}
