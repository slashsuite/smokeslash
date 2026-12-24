import { getGreeting } from "@slashsuite/smokeslash-greetings-api";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/greetings")({
  server: {
    handlers: {
      GET: ({ request }) => getGreeting(request),
    },
  },
});
