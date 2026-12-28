# 0006 Host verification

Date 2026-12-28
Status Accepted

## Context
The CLI can exercise fixtures but cannot read a host's isolation evidence. Ordinary verification can pass with only one registered check.

## Decision
Ship a side-effect-free ESM entry point and declarations alongside the bin. Hosts inject readers, choose any explicit exemptions and propagate the release result's exit code. Release verification snapshots policy and registration before running checks and measures coverage against the six canonical IDs.

## Alternatives
Loading host plugins in the bin would require a runtime discovery and trust contract. Changing ordinary verification would remove its use for partial diagnostics.

## Consequences
The host owns evidence quality and exemption decisions. Adding a canonical check changes release requirements for every host. Revisit the fixed set if hosts need distinct release profiles.
