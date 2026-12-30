import { expect, test, type Page } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
import { snapshot } from "@slashsuite/pixelslash-playwright";

const endpoint = "/__captures";
const first = "https://first.invalid/dock-41";
const second = "https://second.invalid/pier-72";
const hidden =
  /provider-only-93|intake-only-64|private-digest|www\.private|crew@|first\.invalid|second\.invalid/;
const row = (page: Page) => page.getByRole("button", { name: /gmail · send/ });
const detail = (page: Page) => page.getByRole("dialog", { name: "Capture details" });
const start = (page: Page) => page.getByRole("button", { name: "Start local example" });
const reveal = (page: Page, index: number) =>
  page.getByRole("button", { name: `Reveal [link:${index}]` });
const listing = (page: Page) =>
  page.waitForResponse(
    (response) =>
      response.url().endsWith(endpoint) &&
      response.request().postData()?.includes('"list"') === true,
  );

async function open(page: Page) {
  const response = await page.goto("/captures");
  await expect(start(page)).toBeVisible();
  expect(await response?.text()).not.toMatch(/Pier rehearsal|gmail|notice-7|dock-7/);
  expect(await response?.text()).not.toMatch(hidden);
}
async function signIn(page: Page) {
  await open(page);
  const loaded = listing(page);
  await start(page).click();
  const response = await loaded;
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(await response.text()).not.toMatch(hidden);
  expect(await response.text()).not.toMatch(
    /notice-7|dock-7|idempotencyKey|requestId|actor|sessionId|response/,
  );
  await expect(row(page)).toBeVisible();
}

test("an inspector traces a delivery and reads one original at a time", async ({
  page,
  baseURL,
}) => {
  const external: string[] = [];
  const logs: string[] = [];
  page.on("console", (msg) => logs.push(msg.text()));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === baseURL) return route.continue();
    external.push(url.origin);
    return route.abort();
  });
  await test.step("check the signed-out page", async () => {
    await open(page);
    await snapshot(page, "captures");
    await start(page).click();
    await expect(page.getByText("Pier rehearsal")).toBeVisible();
  });
  await test.step("open the redacted detail with the keyboard", async () => {
    await row(page).press("Enter");
    await expect(detail(page)).toContainText(/Recipients2Attachments1/);
    expect(await page.content()).not.toMatch(hidden);
    await expect(reveal(page, 0)).toBeFocused();
    const result = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(result.violations).toEqual([]);
  });
  await test.step("replace one link with another without navigating", async () => {
    const response = page.waitForResponse(
      (r) => r.url().endsWith(endpoint) && r.request().postData()?.includes('"reveal"') === true,
    );
    await reveal(page, 0).press("Enter");
    expect(await (await response).json()).toEqual({ value: first });
    await expect(detail(page)).toContainText(first);
    await reveal(page, 1).click();
    await expect(detail(page)).toContainText(second);
    await expect(detail(page)).not.toContainText(first);
    await expect(detail(page).getByRole("link")).toHaveCount(0);
    await expect(page).toHaveURL(/\/captures$/);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBe(0);
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
      hidden,
    );
    await page.keyboard.press("Escape");
    await expect(row(page)).toBeFocused();
    await expect(page.getByText(second)).toHaveCount(0);
    expect(logs.join(" ")).not.toMatch(hidden);
    expect(external).toEqual([]);
  });
});

test("an inspector finds deliveries by each exact filter", async ({ page }) => {
  await signIn(page);
  const provider = page.getByRole("textbox", { name: "Provider" });
  await provider.fill("gmai");
  await provider.press("Enter");
  await expect(page.getByText("No matching captures")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.getByRole("status")).toContainText("Captures found · 2");
  await expect(provider).toHaveValue("");

  async function find(label: string, value: string, result: RegExp) {
    await test.step(`find by ${label}`, async () => {
      const field = page.getByRole("textbox", { name: label });
      await field.fill(value);
      const loaded = listing(page);
      await page.getByRole("button", { name: "Find captures" }).click();
      expect(await (await loaded).text()).not.toMatch(hidden);
      await expect(page.getByRole("status")).toContainText("Captures found · 1");
      await expect(page.getByRole("button", { name: result })).toBeVisible();
      await field.clear();
    });
  }
  await find("Provider", "gmail", /gmail · send/);
  await find("Operation", "create", /calendar · create/);
  await find("Request ID", "dock-7", /gmail · send/);
  await find("Idempotency key", "event-8", /calendar · create/);
  await expect(page).toHaveURL(/\/captures$/);
});

test("only same-origin private POST requests can inspect the sample", async ({ page, baseURL }) => {
  const headers = { origin: String(baseURL) };
  const data = { action: "list", filters: {} };
  const anonymous = await page.request.post(endpoint, { headers, data });
  expect(anonymous.status()).toBe(401);
  expect(await anonymous.text()).toBe("");
  await signIn(page);
  const denied = await Promise.all([
    page.request.get(endpoint),
    page.request.post(endpoint, { data }),
    page.request.post(endpoint, { headers: { origin: "https://other.invalid" }, data }),
    page.request.post(endpoint, {
      headers: { host: "127.0.0.2", origin: "http://127.0.0.2" },
      data,
    }),
    page.request.post(endpoint, { headers, data: { ...data, scope: "live" } }),
    page.request.post(endpoint, { headers, data: { action: "login", roles: ["reveal"] } }),
  ]);
  expect(denied.map((r) => r.status())).toEqual([403, 403, 403, 403, 400, 400]);
  for (const response of denied) expect(response.headers()["cache-control"]).toBe("no-store");
  expect(await Promise.all(denied.map((r) => r.text()))).toEqual(denied.map(() => ""));
});

test("signing out in another tab discards a late reveal", async ({ page, context }) => {
  await signIn(page);
  const tab = await context.newPage();
  await tab.goto("/captures");
  await expect(row(tab)).toBeVisible();
  await row(page).click();
  const release = Promise.withResolvers<void>();
  const received = Promise.withResolvers<void>();
  await page.route("**/__captures", async (route) => {
    if (!route.request().postData()?.includes('"reveal"')) return route.continue();
    const response = await route.fetch();
    expect(await response.json()).toEqual({ value: first });
    received.resolve();
    await release.promise;
    return route.fulfill({ response });
  });
  await reveal(page, 0).click();
  await received.promise;
  await tab.getByRole("button", { name: "Sign out" }).click();
  await expect(start(page)).toBeVisible();
  const finished = page.waitForEvent(
    "requestfinished",
    (r) => r.postData()?.includes('"reveal"') === true,
  );
  release.resolve();
  await finished;
  await expect(detail(page)).toHaveCount(0);
  await expect(row(page)).toHaveCount(0);
  expect(await page.content()).not.toMatch(hidden);
});

test("the display deadline clears an open link and requires revalidation", async ({ page }) => {
  await page.clock.install();
  await signIn(page);
  await row(page).click();
  await reveal(page, 0).click();
  await expect(detail(page)).toContainText(first);
  await page.clock.fastForward(301000);
  await expect(page.getByText("Capture or session expired")).toBeVisible();
  expect(await page.content()).not.toMatch(hidden);
  await page.getByRole("button", { name: "Recheck access" }).click();
  await expect(row(page)).toBeVisible();
  await expect(detail(page)).toHaveCount(0);
});

test("a missing session removes a previously revealed link", async ({ page, context }) => {
  await signIn(page);
  await row(page).click();
  await reveal(page, 0).click();
  await expect(detail(page)).toContainText(first);
  await context.clearCookies();
  const denied = page.waitForResponse((r) => r.url().endsWith(endpoint) && r.status() === 401);
  await reveal(page, 1).click();
  expect(await (await denied).text()).toBe("");
  await expect(start(page)).toBeVisible();
  await expect(row(page)).toHaveCount(0);
  expect(await page.content()).not.toMatch(hidden);
});

test("a delayed search cannot overwrite a replacement session", async ({ page, context }) => {
  await signIn(page);
  const tab = await context.newPage();
  await tab.goto("/captures");
  await expect(row(tab)).toBeVisible();
  const release = Promise.withResolvers<void>();
  const received = Promise.withResolvers<void>();
  await page.route("**/__captures", async (route) => {
    if (!route.request().postData()?.includes('"gmail"')) return route.continue();
    const response = await route.fetch();
    expect(await response.text()).not.toContain("calendar");
    received.resolve();
    await release.promise;
    return route.fulfill({ response });
  });
  const field = page.getByRole("textbox", { name: "Provider" });
  await field.fill("gmail");
  await field.press("Enter");
  await received.promise;
  await expect(page.getByRole("status")).toContainText("Finding captures");
  await tab.getByRole("button", { name: "Sign out" }).click();
  await expect(start(page)).toBeVisible();
  await start(tab).click();
  await expect(page.getByRole("status")).toContainText("Captures found · 2");
  const finished = page.waitForEvent(
    "requestfinished",
    (r) => r.postData()?.includes('"gmail"') === true,
  );
  release.resolve();
  await finished;
  await expect(field).toHaveValue("");
  await expect(page.getByRole("button", { name: /calendar · create/ })).toBeVisible();
});

test("returning to the page during sign-in still loads the new session", async ({ page }) => {
  await open(page);
  const held = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  await page.route("**/__captures", async (route) => {
    if (route.request().postData()?.includes('"login"')) {
      held.resolve();
      await resume.promise;
    }
    return route.continue();
  });
  await start(page).click();
  await held.promise;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  resume.resolve();
  await expect(row(page)).toBeVisible();
});
