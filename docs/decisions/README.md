# Architecture decisions

Record a choice that affects project boundaries or constrains future work in the
PR that implements it. Update [the project map](../../ARCHITECTURE.md) when a
boundary changes. Use the next number in `NNNN-short-title.md`. If a decision
changes, link the old and new records and mark the old one superseded.

- [0013 PostgreSQL capture log](0013-capture-postgres.md) extends [0004 Capture](0004-capture.md) and [0011 Scoped application transactions](0011-runtime-transactions.md).
- [0014 Private capture viewer](0014-capture-viewer.md) extends [0004 Capture](0004-capture.md).
- [0012 Automatic package releases](0012-package-release.md) extends [0007 Bun package](0007-bun-package.md).
- [0011 Scoped application transactions](0011-runtime-transactions.md) extends [0003 PostgreSQL workspace isolation](0003-postgres.md) and [0009 Server sessions](0009-sessions.md).

## Record format

```markdown
# NNNN Short title

Date YYYY-MM-DD
Status Accepted

## Context
What problem and constraints drove the choice?

## Decision
What did we choose and which projects does it affect?

## Alternatives
Which other approaches did we consider and why did we set them aside?

## Consequences
What gets easier, what costs more and what would justify revisiting this?
```
