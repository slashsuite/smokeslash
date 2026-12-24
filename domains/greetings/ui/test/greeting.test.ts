import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { GreetingPage } from "../src/index.tsx";

it("renders the greeting", () => {
  const html = renderToStaticMarkup(createElement(GreetingPage));
  expect(html).toContain("Hello, world, from SmokeSlash.");
});
