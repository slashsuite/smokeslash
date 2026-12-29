import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { snapshot } from "@slashsuite/pixelslash-playwright";

import {
  statuses,
  initialMarkers,
  trigger,
  note,
  confirm,
  start,
  choose,
  verify,
  save,
  api,
  testNote,
  liveNote,
} from "./inspections";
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
  await expect(page.getByRole("button")).toHaveCount(0);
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
    await expect(page.getByRole("button", { name: "Start staff example" })).toBeVisible();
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
  await expect(page.getByRole("button", { name: "Start staff example" })).toBeEnabled();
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

test("keyboard confirmation cancels without losing a draft", async ({ page }) => {
  await start(page);
  const before = await verify(page, false, []);
  await note(page).fill("Unfinished");
  await trigger(page).press("ArrowDown");
  await expect(page.getByRole("menuitem")).toHaveText(["Pier rehearsal (current)", "Live"]);
  await accessible(page);
  await snapshot(page, "staff-menu");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Changes will affect live records and messages may be sent.");
  await expect(dialog).toContainText("Unsaved changes will be discarded.");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await dialog.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished));
  });
  await accessible(page);
  await snapshot(page, "return-live");
  await page.keyboard.press("Escape");
  await expect(trigger(page)).toBeFocused();
  await expect(note(page)).toHaveValue("Unfinished");
  expect(await verify(page, false, [])).toBe(before);
});

test("both directions clear selection and isolate records and users", async ({ page, browser }) => {
  const other = await browser.newPage();
  try {
    await start(other);
    const independent = await verify(other, false, []);
    await start(page);
    const old = await verify(page, false, []);
    await save(page, "Pier");
    await verify(page, false, [testNote]);
    await page.getByRole("button", { name: testNote, exact: true }).click();
    await note(page).fill("Discard this");
    await choose(page, "Live");
    await confirm(page).click();
    await verify(page, true, []);
    await expect(page.getByText(/Selected inspection|Captured locally/)).toHaveCount(0);
    await expect(note(page)).toHaveValue("");
    expect((await api(page, "save", old)).status()).toBe(409);
    await save(page, "Dock");
    await verify(page, true, [liveNote]);
    await choose(page, "Pier rehearsal");
    await confirm(page).click();
    await verify(page, false, [testNote]);
    await expect(page.getByText(/Selected inspection|Simulated locally/)).toHaveCount(0);
    expect((await api(page, "save", old)).status()).toBe(409);
    expect(await verify(other, false, [])).toBe(independent);
  } finally {
    await other.close();
  }
});

test("denial refreshes the previous workspace before restoring writes", async ({ page }) => {
  await start(page);
  const sibling = await page.context().newPage();
  await sibling.goto("/workspaces");
  await note(sibling).fill("Still editing");
  await note(page).fill("Keep this too");
  await choose(page, "Live");
  expect((await api(page, "deny")).ok()).toBe(true);
  await confirm(page).click();
  await expect(page.getByText(/Request not confirmed/)).toBeVisible();
  await verify(page, false, []);
  await expect(trigger(page)).toHaveCount(0);
  await expect(trigger(sibling)).toHaveCount(0);
  await expect(note(sibling)).toHaveValue("Still editing");
  await expect(note(page)).toHaveValue("Keep this too");
  await save(page, "Pier");
  await verify(page, false, [testNote]);
});

test("revoking a target removes it after confirmation", async ({ page }) => {
  await start(page);
  await choose(page, "Live");
  await confirm(page).click();
  await verify(page, true, []);
  await choose(page, "Pier rehearsal");
  expect((await api(page, "revoke")).ok()).toBe(true);
  await confirm(page).click();
  await expect(page.getByText(/Request not confirmed/)).toBeVisible();
  await verify(page, true, []);
  await expect(trigger(page)).toHaveCount(0);
});

test("revoked current workspace never falls back to live", async ({ page }) => {
  await start(page);
  const previous = await verify(page, false, []);
  expect((await api(page, "revoke")).ok()).toBe(true);
  await note(page).fill("Rejected");
  await page.getByRole("button", { name: "Save inspection" }).click();
  await expect(statuses(page).last()).toHaveAttribute("data-mode", "unknown");
  await expect(note(page)).toHaveCount(0);
  expect(await (await api(page, "current")).json()).toEqual({ signedOut: true });
  await page.getByRole("button", { name: "Sign in as new staff" }).click();
  expect(await verify(page, false, [])).not.toBe(previous);
});

test("lost acknowledgement locks actions until independent recovery", async ({ page }) => {
  await start(page);
  const release = Promise.withResolvers<void>();
  const committed = Promise.withResolvers<void>();
  let requests = 0;
  await page.route("**/__inspection/switch", async (route) => {
    requests++;
    expect(route.request().postData()).toBe('{"kind":"live"}');
    const response = await route.fetch();
    expect(response.status()).toBe(204);
    committed.resolve();
    await release.promise;
    await route.abort();
  });
  await page.route("**/__inspection/current", (route) => route.abort(), { times: 1 });
  await choose(page, "Live");
  await confirm(page).evaluate((button) => {
    if (button instanceof HTMLButtonElement) {
      button.click();
      button.click();
    }
  });
  await committed.promise;
  await expect(page.getByText("Checking workspace...")).toBeVisible();
  await expect(note(page)).toHaveCount(0);
  await expect(trigger(page)).toHaveCount(0);
  release.resolve();
  await expect(statuses(page).last()).toHaveAttribute("data-mode", "unknown");
  await expect(note(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Recheck session" }).click();
  await verify(page, true, []);
  expect(requests).toBe(1);
});

test("a late read cannot restore old data in a sibling tab", async ({ page, context }) => {
  await start(page);
  await save(page, "Pier");
  const tab = await context.newPage();
  const release = Promise.withResolvers<void>();
  const captured = Promise.withResolvers<void>();
  await tab.route(
    "**/__inspection/current",
    async (route) => {
      const response = await route.fetch();
      captured.resolve();
      await release.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await tab.goto("/workspaces?scope=live&record=0");
  await captured.promise;
  await choose(page, "Live");
  await confirm(page).click();
  await verify(page, true, []);
  await verify(tab, true, []);
  const loaded = tab.waitForEvent("requestfinished", (r) => r.url().endsWith("/current"));
  release.resolve();
  await loaded;
  await verify(tab, true, []);
  await expect(tab.getByText(testNote, { exact: true })).toHaveCount(0);
});

test("an outstanding save from another tab cannot cross a switch", async ({ page, context }) => {
  await start(page);
  const tab = await context.newPage();
  await tab.goto("/workspaces?scope=live&record=0");
  await verify(tab, false, []);
  const pending = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await tab.route("**/__inspection/save", async (route) => {
    pending.resolve();
    await release.promise;
    await route.continue();
  });
  await note(tab).fill("Outdated");
  await tab.getByRole("button", { name: "Save inspection" }).click();
  await pending.promise;
  await choose(page, "Live");
  await confirm(page).click();
  await verify(page, true, []);
  release.resolve();
  await expect(tab.getByText(/Request not confirmed/)).toBeVisible();
  await verify(tab, true, []);
  await choose(tab, "Pier rehearsal");
  await confirm(tab).click();
  await expect(tab).toHaveURL(/\/workspaces$/);
  await verify(tab, false, []);
  await verify(page, false, []);
});

test("direct links and Back use the session, never the requested scope", async ({ page }) => {
  await start(page);
  await page.goto("/workspaces?scope=live&record=42");
  await verify(page, false, []);
  await page.goto("/workspaces?scope=uat&record=0");
  await choose(page, "Live");
  await confirm(page).click();
  await verify(page, true, []);
  await expect(page).toHaveURL(/\/workspaces$/);
  await page.goBack();
  await expect(page).toHaveURL(/record=42/);
  await verify(page, true, []);
  await expect(page.getByText(/Selected inspection/)).toHaveCount(0);
});
