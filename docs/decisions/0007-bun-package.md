# 0007 One ESM graph for Bun hosts

Date 2026-12-28
Status Accepted

## Context
Workspace issuance uses object identity. Independent bundles can reject legitimate contexts.

## Decision
The CLI publishes the five private domain entry points as typed subpaths in one package. Compile their reachable modules together and link their imports and declarations to the same emitted files. Restrict public access with the export map. Keep SQL explicit and React, UISlash and Drizzle optional.

## Alternatives
Separate releases would require coordinating compatible versions and ensuring a single installed engine. Per-entry bundles would duplicate the issuance registry.

## Consequences
The package build owns internal path rewriting. Clean tarball tests exercise identity, offline providers, migrations and rendering whenever these boundaries change.
