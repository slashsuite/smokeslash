# 0013 PostgreSQL capture log

Date 2026-12-30
Status Accepted

## Context

[0004](0004-capture.md) requires one atomic decision per partition. Workers with separate memory logs can both accept a retry or consume the same fault. The shared workspace lock in [0011](0011-runtime-transactions.md) allows concurrent application transactions.

## Decision

Add a private capture adapter on the scoped PostgreSQL runtime. Forward an optional attempt deadline into the existing checks before work and after the host session fence. Keep the workspace shared lock through commit. A revocation that takes the exclusive lock first prevents the append. A later revocation waits.

For each append, take a transaction advisory lock on a hash of the ordered application, tenant, scope kind, workspace and run tuple. Empty text represents an absent tenant or UAT run. Start the ordered history query in a separate READ COMMITTED statement after acquiring the lock. Use all five columns for equality and force the workspace RLS policies. The table accepts only UAT and smoke. Hash collisions can cause extra waiting only.

Use an identity column for append order and an indexed expiry time for retention. Keep the complete entry as JSON, including originals for authorized reveal. Provider responses remain visible to inspectors. Providers must keep those responses safe. Reject lossy data before insertion.

Removal takes the same partition lock. A second advisory lock serializes cleanup batches across partitions in a separate key space. Count the rows that DELETE returns. The externally provisioned cleanup login bypasses RLS for cross-partition expiry and has only DELETE and metadata SELECT. Application operations always use the scoped runtime.

## Alternatives

A row lock cannot protect the first decision on an empty partition. A history query that also takes the advisory lock can use a snapshot from before the wait. Locking cleanup candidates with SELECT FOR UPDATE would require UPDATE privileges.

## Consequences

Workers in one partition wait for each other. Keep decisions short and limit retention. History excludes expired rows even when physical cleanup lags. Hosts must schedule cleanup and protect original links in storage, traces and backups. The [installation guide](../../domains/capture/postgres/README.md) details the role separation. This change leaves host activation, distribution and release automation unchanged.
