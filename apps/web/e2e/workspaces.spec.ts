import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { snapshot } from "@slashsuite/pixelslash-playwright";

function statuses(page: Page) {
  return page.getByRole("status", { name: "Environment mode" });
}
async function initialMarkers(page: Page) {
  const regions = statuses(page);
  await expect(regions).toHaveCount(2);
  await expect(regions.first()).toHaveAttribute("data-testid", "environment-mode");
  await expect(regions.last()).toHaveAttribute("data-testid", "environment-mode");
  await expect(regions.first()).toHaveAttribute("data-mode", "live");
  await expect(regions.last()).toHaveAttribute("data-mode", "test");
  await expect(regions.last()).toHaveAttribute("data-kind", "uat");
  await expect(regions.last()).toHaveAttribute("data-delivery", "captured");
}
async function accessible(page: Page) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(result.violations).toEqual([]);
}

test.describe("First paint", () => {
  test.use({ javaScriptEnabled: false });
  test("renders both modes before hydration", async ({ page }) => {
    await page.goto("/workspaces");
    await initialMarkers(page);
    await expect(statuses(page)).toHaveText(["Live", /TEST MODE · UAT/]);
  });
});

test("public response omits private workspace data", async ({ page }) => {
  const response = await page.goto("/workspaces?public=true");
  expect(await response?.text()).not.toMatch(
    /Harbour restoration|data-delivery|Messages captured|NorthWestBreakwater/,
  );
  await expect(statuses(page)).toHaveText("TEST MODE · UAT");
});

test("keyboard selection expires inside the dialog and on the page", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (
      message.type() === "error" ||
      /hydrat|did not match|Minified React error/i.test(message.text())
    )
      errors.push(message.text());
  });
  const start = new Date("2026-01-01T00:00:00Z");
  await page.clock.install({ time: start });
  await page.clock.pauseAt(new Date(start.getTime() + 60000));
  await page.goto("/workspaces");
  const selector = page.getByRole("combobox", { name: "Workspace" });
  await expect(selector).toBeEnabled();
  await initialMarkers(page);
  await expect(page).toHaveURL(/\/workspaces$/);
  await page.getByRole("button", { name: "Review inspection" }).press("Shift+Tab");
  await expect(selector).toBeFocused();
  await selector.press("ArrowDown");
  await expect(statuses(page).last()).toHaveAttribute("data-kind", "smoke");
  await page.clock.fastForward(2000);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  const warning = page.getByRole("dialog").getByRole("status", { name: "Environment mode" });
  await expect(warning).toBeVisible();
  await expect(warning).toContainText("TEST MODE");
  await page.clock.fastForward(1100);
  await expect(warning).toHaveAttribute("data-mode", "unknown");
  await page.keyboard.press("Escape");
  await expect(statuses(page).last()).toContainText("Environment unknown");
  expect(errors).toEqual([]);
});

for (const width of [360, 640]) {
  test(`long workspace fits at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/workspaces");
    const warning = statuses(page).last();
    await expect(warning).toMatchAriaSnapshot(`
 - status "Environment mode":
   - paragraph: TEST MODE · UAT
   - paragraph: Harbour restoration · ${"NorthWestBreakwater".repeat(8)}
   - paragraph: Messages captured
 `);
    await expect(
      warning.getByTitle("Harbour restoration · " + "NorthWestBreakwater".repeat(8)),
    ).toBeVisible();
    await expect(warning.getByText("TEST MODE", { exact: false })).toHaveCSS("font-size", "16px");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await accessible(page);
    await snapshot(page, `workspaces-${width}`);
  });
}

test("workspace controls keep contrast through hydration", async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 800 });
  // Freeze each control where its disabled-to-enabled fade fell below 4.5:1.
  await page.addInitScript(() => {
    document.addEventListener("transitionrun", (event) => {
      const control = event.target;
      if (!(control instanceof HTMLButtonElement || control instanceof HTMLSelectElement)) return;
      const fraction = control instanceof HTMLSelectElement ? 0.1 : 0.3;
      for (const animation of control.getAnimations()) {
        const duration = animation.effect?.getTiming().duration;
        if (typeof duration === "number" && duration > 0) {
          animation.pause();
          animation.currentTime = duration * fraction;
        }
      }
    });
  });
  await page.goto("/workspaces");
  await expect(page.getByRole("combobox", { name: "Workspace" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Review inspection" })).toBeEnabled();
  await accessible(page);
});

test("a thirty-day rehearsal survives the browser timer limit", async ({ page }) => {
  await page.clock.install();
  await page.goto("/workspaces");
  const warning = statuses(page).last();
  await page.getByRole("button", { name: "Review inspection" }).click();
  await page.getByRole("dialog").press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.clock.fastForward(2147483647);
  await expect(warning).toHaveAttribute("data-mode", "test");
  await page.clock.fastForward(2592000000 - 2147483647);
  await expect(warning).toHaveAttribute("data-mode", "unknown");
  await expect(warning).not.toHaveAttribute("data-delivery", "captured");
  await page.getByRole("button", { name: "Review inspection" }).click();
  await expect(
    page.getByRole("dialog").getByRole("status", { name: "Environment mode" }),
  ).toHaveAttribute("data-mode", "unknown");
});
