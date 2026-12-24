import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@slashsuite/ui-react";
import { GreetingPage } from "@slashsuite/smokeslash-greetings-ui";

export const Route = createFileRoute("/")({
  component: Home,
});

function Home() {
  return (
    <AppShell>
      <GreetingPage />
    </AppShell>
  );
}
