import { CaptureViewer } from "@slashsuite/smokeslash-capture-ui";
import { AppShell, ListLayout, Text } from "@slashsuite/ui-react";
import { createFileRoute, useHydrated } from "@tanstack/react-router";

export const Route = createFileRoute("/captures")({ component: Captures });

function post(input: unknown) {
  return fetch("/__captures", {
    method: "POST",
    mode: "same-origin",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(8000),
  });
}

function Captures() {
  const local = useHydrated() && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  return (
    <AppShell>
      <ListLayout title="Captured requests">
        {local ? <CaptureViewer post={post} /> : <Text>Local inspection only</Text>}
      </ListLayout>
    </AppShell>
  );
}
