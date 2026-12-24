import { join } from "node:path";
import { expect, test } from "vitest";
import { checkGates } from "./gates.ts";

test("gate.json matches CI and only the separate audit job fails on advisories", () => {
  expect.hasAssertions();
  checkGates(join(import.meta.dirname, "../.."));
});
