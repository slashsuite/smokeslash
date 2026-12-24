import { expect, test } from "@playwright/test";
import { snapshot } from "@slashsuite/pixelslash-playwright";

test("the home page renders", async ({ page }) => {
  const pageErrors: Error[] = [];
  page.on("pageerror", (error) => pageErrors.push(error));
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect(page.locator("h1")).toHaveText("SmokeSlash");
  await expect(page.getByText("Hello, world, from SmokeSlash.")).toBeVisible();
  await expect(page.getByText("Something went wrong")).toBeHidden();
  expect(pageErrors.map((error) => error.message)).toEqual([]);
  await snapshot(page, "home");
});
