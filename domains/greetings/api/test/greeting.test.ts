import { expect, it } from "vitest";
import { getGreeting } from "../src/index.ts";

it("decodes a name from the request", async () => {
  const response = getGreeting(new Request("https://example.test/api/greetings?name=Ada+May"));
  const message = "Hello, Ada May, from SmokeSlash.";
  expect(await response.json()).toEqual({ message });
});

it("greets the world when the name is omitted", async () => {
  const response = getGreeting(new Request("https://example.test/api/greetings"));
  const message = "Hello, world, from SmokeSlash.";
  expect(await response.json()).toEqual({ message });
});
