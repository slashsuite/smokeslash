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

## Staff switching

Consumers of the bundled package import these exports from
`@slashsuite/smokeslash/workspaces/ui`.

Use the standalone `WorkspaceMenu` with a host-authenticated `WorkspaceSession`.
To compose it, pass the same immutable state object to both components.

```tsx
<EnvironmentMode
  state={session.state}
  menu={<WorkspaceMenu session={session} unsaved={hasDrafts} />}
/>
```

Project `current(context)` into `scope`, `state` and `choices`. Include the
current choice and only approved alternatives. Give each UAT choice its
workspaceId and a unique short name matching the indicator. Live needs only
`kind: "live"`. Omit the menu for fixed services and portals. Unknown, expired,
smoke and mismatched snapshots or missing alternatives have no switch action.
A standalone menu shows the current choice on its button. Keep a status
visible even when the menu disappears.

The host implements `switchTo(scope): Promise<void>`. Block all module actions
synchronously, then send only the destination scope using authenticated,
CSRF-protected transport bound to the rendering form version. On the server
recheck policy and call `switchTo(context, scope)`. Keep the session ID and
replacement private. See [session fencing](../../../docs/decisions/0009-sessions.md).

Invalidate outstanding loads and notify sibling tabs to revalidate. Get a
fresh snapshot independently even after denial or a lost response. Never
retry a mutation automatically. Keep writes locked until verification succeeds,
or require sign-in. Replace the snapshot object on recovery. Remount all
scoped modules together, clear caches, selections and drafts and replace
detail routes with a safe landing page. Recheck restored history entries.
A tab notification is only an invalidation hint. Fence every server write
against the form version even when the browser misses a notification.

### Local example

Run `bun run dev` in `apps/web` and open `/workspaces` on loopback. Choose
**Start staff example**. Save a note, select it and type a draft. Open
**Workspace: Pier rehearsal**, choose **Live** and cancel or confirm. Switch
back to see the original test note. Another tab shares that session. A
separate browser context gets its own synthetic identity and store.

The Vite fixture uses a one-hour HttpOnly login binding and a separate form
version. No real provider is connected. Even Live receipts are simulations.
The fixture resets when the local server stops. The public query only
changes the example presentation. Real portals must enforce read-only
policy on the server and must never receive a staff adapter.
