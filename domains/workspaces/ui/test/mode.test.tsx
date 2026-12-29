import { AppShell } from "@slashsuite/ui-react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import {
  WorkspaceMenu,
  type WorkspaceSession,
  EnvironmentMode,
  PublicEnvironmentMode,
  type PublicEnvironment,
} from "../src";

const uat = {
  mode: "test",
  kind: "uat",
  serverNow: 10,
  name: "<Pier>",
  delivery: "captured",
} as const;
const smoke = { ...uat, kind: "smoke", expiresAt: 11 } as const;
function render(state: unknown) {
  // @ts-expect-error Exercise malformed data from untyped hosts.
  return renderToString(<EnvironmentMode state={state} />);
}
function external(state: PublicEnvironment) {
  return renderToString(<PublicEnvironmentMode state={state} />);
}
test("only explicit live shows Live", () => {
  expect(render({ mode: "live" })).toContain('data-mode="live"');
  expect(external({ mode: "live" })).toContain(">Live<");
});
test("one named status escapes names and exposes Bombadil markers", () => {
  const html = render(uat);
  expect(html.match(/role="status"/g)).toHaveLength(1);
  for (const value of [
    'aria-label="Environment mode"',
    'data-testid="environment-mode"',
    'data-mode="test"',
    'data-kind="uat"',
    'data-delivery="captured"',
    "TEST MODE · UAT",
    "&lt;Pier&gt;",
  ])
    expect(html).toContain(value);
  expect(render(smoke)).toContain("TEST MODE · SMOKE");
});
test.each([
  ["captured", "Messages captured"],
  ["real", "Real delivery"],
  ["unverified", "Delivery not verified"],
] as const)("delivery %s is independent", (delivery, label) => {
  const html = render({ ...smoke, delivery });
  expect(html).toContain(label);
  expect(html.includes("Messages captured")).toBe(delivery === "captured");
});
test("invalid or stale snapshots fail closed", () => {
  for (const state of [
    undefined,
    null,
    {},
    { mode: "unknown" },
    { mode: "LIVE" },
    { ...uat, kind: "demo" },
    { ...uat, name: " " },
    { ...uat, name: 42 },
    { ...uat, delivery: "constructor" },
    { ...uat, delivery: undefined },
    { ...uat, serverNow: undefined },
    { ...uat, serverNow: NaN },
    { ...uat, expiresAt: null },
    { ...smoke, expiresAt: undefined },
    { ...smoke, expiresAt: 10 },
    { ...smoke, expiresAt: 9 },
    { ...smoke, expiresAt: Infinity },
    { ...smoke, expiresAt: "11" },
  ]) {
    const html = render(state);
    expect(html).toContain('data-mode="unknown"');
    expect(html).not.toMatch(/Live|data-kind|data-delivery|captured|Pier/);
  }
});
test("public output strips details even from a wider object and checks deadlines", () => {
  for (const state of [uat, smoke]) {
    const wider = { ...state, id: "private-id" };
    const html = external(wider);
    expect(html).toContain("TEST MODE");
    expect(html).not.toMatch(/Pier|private-id|delivery|captured/);
    expect(external({ ...state, expiresAt: 10 })).toContain('data-mode="unknown"');
  }
});

test("name stays at body size in a compact host", () => {
  const html = renderToString(
    <AppShell density="compact">
      <EnvironmentMode state={uat} />
    </AppShell>,
  );
  expect(html).not.toMatch(/text-sm\/5[^>]*><bdi>/);
});

const scope = { kind: "uat", workspaceId: "pier" } as const;
const session: WorkspaceSession = {
  state: uat,
  scope,
  choices: [{ ...scope, name: uat.name }, { kind: "live" }],
  async switchTo() {},
};
test("the standalone staff menu adds no status when composed", () => {
  const menu = <WorkspaceMenu session={session} />;
  const html = renderToString(menu);
  expect(html).toContain("Workspace: &lt;Pier&gt;");
  expect(html).not.toContain('role="status"');
  const header = renderToString(<EnvironmentMode state={uat} menu={menu} />);
  expect(header.match(/role="status"/g)).toHaveLength(1);
  expect(header).toContain("Workspace:");
  expect(renderToString(<EnvironmentMode state={{ mode: "unknown" }} menu={menu} />)).not.toContain(
    "Workspace:",
  );
});
test("public, fixed, invalid, expired and revoked sessions have no actions", () => {
  for (const state of [uat, smoke, { mode: "live" } as const]) {
    expect(render(state)).not.toContain("<button");
    expect(external(state)).not.toContain("<button");
  }
  for (const change of [
    { state: smoke },
    { state: { mode: "unknown" } as const },
    { state: { ...uat, expiresAt: 10 } },
    { choices: [] },
    { choices: [{ ...scope, name: uat.name }] },
    { choices: [{ kind: "live" } as const] },
  ]) {
    expect(renderToString(<WorkspaceMenu session={{ ...session, ...change }} />)).toBe("");
  }
});

test("malformed placements and host choices cannot enable switching", () => {
  const menu = <WorkspaceMenu session={session} />;
  for (const state of [null, undefined]) {
    // @ts-expect-error Invalid host placement.
    expect(renderToString(<EnvironmentMode state={state} menu={menu} />)).not.toContain(
      "Workspace:",
    );
  }
  // @ts-expect-error A non-string value must not be coerced to a delivery label.
  const malformed: WorkspaceSession = { ...session, state: { ...uat, delivery: ["captured"] } };
  const header = renderToString(
    <EnvironmentMode state={malformed.state} menu={<WorkspaceMenu session={malformed} />} />,
  );
  expect(header).toContain("Environment unknown");
  expect(header).not.toContain("Workspace:");
  for (const choice of [null, smoke, { kind: "uat", name: 42, workspaceId: "bad" }]) {
    // @ts-expect-error Deliberately malformed host choice.
    const choices: WorkspaceSession["choices"] = [{ ...scope, name: uat.name }, choice];
    expect(renderToString(<WorkspaceMenu session={{ ...session, choices }} />)).toBe("");
  }
});
