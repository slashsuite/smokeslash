import { expect, type Page } from "@playwright/test";
export function statuses(page: Page) {
  return page.getByRole("status", { name: "Environment mode" });
}
export async function initialMarkers(page: Page) {
  const regions = statuses(page);
  await expect(regions).toHaveCount(2);
  await expect(regions.first()).toHaveAttribute("data-testid", "environment-mode");
  await expect(regions.last()).toHaveAttribute("data-testid", "environment-mode");
  await expect(regions.first()).toHaveAttribute("data-mode", "live");
  await expect(regions.last()).toHaveAttribute("data-mode", "test");
  await expect(regions.last()).toHaveAttribute("data-kind", "uat");
  await expect(regions.last()).toHaveAttribute("data-delivery", "captured");
}
export const trigger = (page: Page) => page.getByRole("button", { name: /Workspace:/ });
export const note = (page: Page) => page.getByRole("textbox", { name: "Inspection note" });
export const confirm = (page: Page) =>
  page.getByRole("alertdialog").getByRole("button", { name: /^Switch/ });
export async function start(page: Page) {
  await page.goto("/workspaces");
  await page.getByRole("button", { name: "Start staff example" }).click();
  await expect(trigger(page)).toHaveText("Workspace: Pier rehearsal");
}
export async function choose(page: Page, name: string) {
  await trigger(page).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
  await expect(confirm(page)).toBeVisible();
}

export const api = (page: Page, action: string, form?: string) =>
  page.request.post("/__inspection/" + action, {
    headers: { "X-Inspection": "staff", ...(form ? { "If-Match": form } : {}) },
    data: JSON.stringify("old note"),
  });
export async function verify(page: Page, live: boolean, texts: string[]) {
  const provider = live ? "Live simulation" : "Capture only";
  await expect(statuses(page).last()).toContainText(live ? "Live" : "Pier rehearsal");
  await expect(page.getByText(`Inspection report: ${texts.length} · ${provider}`)).toBeVisible();
  const response = await api(page, "current");
  expect(response.ok()).toBe(true);
  const data: unknown = await response.json();

  expect(data).toMatchObject({
    scope: live ? { kind: "live" } : { kind: "uat", workspaceId: "pier" },
    state: live ? { mode: "live" } : { mode: "test", name: "Pier rehearsal", delivery: "captured" },
    records: texts.map((text, id) => ({ id, text })),
    report: texts.length,
    receipts: texts.map((text) => (live ? "Simulated locally: " : "Captured locally: ") + text),
    provider,
  });
  expect(data).not.toHaveProperty("sessionId");
  expect(data).not.toHaveProperty("actor");
  expect(data).not.toHaveProperty("requestId");
  expect(data).not.toHaveProperty("tenant");
  if (texts.length)
    await expect(page.getByText(live ? /Simulated locally:/ : /Captured locally:/)).toBeVisible();
  await Promise.all(
    texts.map((text) =>
      expect(page.getByRole("button", { name: text, exact: true })).toBeVisible(),
    ),
  );
  return formVersion(data);
}
function formVersion(data: unknown) {
  if (!data || typeof data !== "object" || !("form" in data) || typeof data.form !== "string")
    throw new Error("Missing form");
  return data.form;
}
export async function save(page: Page, text: string) {
  await note(page).fill(text);
  await page.getByRole("button", { name: "Save inspection" }).click();
  await expect(note(page)).toHaveValue("");
}
export const testNote = "Pier";
export const liveNote = "Dock";
