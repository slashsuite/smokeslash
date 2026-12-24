# Workspace status

Import `EnvironmentMode` and its `Environment` state type from
`@slashsuite/smokeslash-workspaces-ui`. Supply the same server-verified snapshot
for SSR and hydration. This display never authorises access. Use UISlash theme
tokens, scan this package and UISlash with Tailwind, and pass an optional
`className` to the status region.

```tsx
<EnvironmentMode state={verified} menu={authorisedMenu} />
<EnvironmentMode state={{ mode: "live" }} />
<PublicEnvironmentMode state={{ mode: "test", kind: "uat", serverNow }} />
```

Use `{ mode: "unknown" }` when verification fails. Test snapshots contain
`mode: "test"`, `kind` (uat or smoke), a safe display `name`, `serverNow` and
`delivery` (captured, real or unverified). Set captured only after the engine
delivery check. Use the workspace deadline for `expiresAt`, never the context
expiry. Timestamps are integer milliseconds since the Unix epoch. Only UAT
may omit the deadline. The countdown starts at hydration. Supply a fresh
snapshot on every workspace selection and later mount, including inside a dialog.
Reusing an old serverNow would restart the countdown. Place the same component
inside each modal so the warning remains accessible.

For public pages, construct a separate `PublicEnvironment` on the server before
serialization. Include only mode and, for tests, kind and timing fields.
Rendering a restricted view cannot scrub data already in a loader payload.
See `/workspaces` and `/workspaces?public=true` for synthetic examples.

## Bombadil contract

Each placement exposes one `role="status"` named `Environment mode`, with
`data-testid="environment-mode"` and `data-mode="live|test|unknown"`.
Only tests carry `data-kind="uat|smoke"`. Only internal tests carry
`data-delivery="captured|real|unverified"`. Scope queries to the placement
when a page has several. The host owns the optional menu and its permissions.
