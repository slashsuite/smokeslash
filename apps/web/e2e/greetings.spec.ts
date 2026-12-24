import { expect, test } from "@playwright/test";

test("the web app serves the greetings API", async ({ request }) => {
  const response = await request.get("/api/greetings", { params: { name: "Ada" } });
  expect(response.ok()).toBe(true);
  const message = "Hello, Ada, from SmokeSlash.";
  expect(await response.json()).toEqual({ message });
});
