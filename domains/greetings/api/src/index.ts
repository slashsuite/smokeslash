import { greet } from "@slashsuite/smokeslash-greetings";

export function getGreeting(request: Request): Response {
  const name = new URL(request.url).searchParams.get("name") ?? "world";
  return Response.json({ message: greet(name) });
}
