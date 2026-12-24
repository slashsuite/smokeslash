# 0003 PostgreSQL workspace isolation

Date 2026-12-24
Status Accepted

## Context

A missing filter in a host query can mix live and test data. A pooled connection can outlive a request.

## Decision

Keep the engine driver independent. The PostgreSQL adapter accepts two Drizzle databases and passes the scoped transaction to host record callbacks. The host classifies data and applies migrations. Restrictive RLS compares five transaction-local settings. Shared workspace locks serialize access with revocation and closure. A separate privileged transaction persists lazy expiry after a rejected operation.

## Alternatives

Session settings survive pool reuse. Query filters alone leave raw SQL unprotected. A common record schema would bind consumers to one data model.

## Consequences

Hosts must keep runtime roles separate from ownership, protect reporting paths and trust all SQL executed with those roles. Long callbacks delay closure. Tests need an isolated PostgreSQL 18 instance. Add driver support only after proving transaction affinity and rollback with the same suite.
