# 0002 Workspace status takes verified snapshots

Date 2026-12-24
Status Accepted

## Context
Fixed services and selectable workspaces need the same warning on first paint.

## Decision
The web app composes a read-only React package in domains/workspaces/ui.
Hosts verify mode and delivery, project public data before serialization and
supply authorised controls. The UI counts down from server time.

## Alternatives
Importing the engine into the UI would couple consumers to a backend.
Reading the browser clock during render could disagree with server markup.

## Consequences
Hosts can share the display across backends. They must refresh stale snapshots
and repeat the warning in modal content. Access checks remain server-side.
