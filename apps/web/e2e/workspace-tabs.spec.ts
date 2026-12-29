import { expect, test } from "@playwright/test";
import { start, save, choose, confirm, verify, testNote, note, trigger } from "./inspections";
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
  await expect(tab).toHaveURL(/\/workspaces$/);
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
  await expect(tab).toHaveURL(/\/workspaces$/);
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

test("another tab's draft is covered by the warning even when this tab is clean", async ({
  page,
  context,
}) => {
  await start(page);
  const tab = await context.newPage();
  await tab.goto("/workspaces?scope=uat&record=0");
  await note(tab).fill("Other tab draft");
  await choose(page, "Live");
  await expect(page.getByRole("alertdialog")).toContainText(
    "Any unsaved changes in other tabs for this session will be discarded.",
  );
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(trigger(page)).toBeFocused();
  await expect(note(tab)).toHaveValue("Other tab draft");
  await choose(page, "Live");
  await confirm(page).click();
  await verify(tab, true, []);
  await expect(tab).toHaveURL(/\/workspaces$/);
  await expect(note(tab)).toHaveValue("");
});
