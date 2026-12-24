# 0001 Explicit execution context

Date 2026-12-24
Status Accepted

## Context
A synthetic request can share a tenant, server process and worker pool with live requests.

## Decision
The workspaces engine passes immutable verified contexts explicitly. Services authenticate a message for one operation and payload and reconstruct authority locally. The example app owns identity. The engine uses Web Crypto and has no runtime dependencies.

## Alternatives
Ambient request state needs runtime-specific propagation and cannot establish authority across a queue. A test flag cannot distinguish collaborative sessions from independent runs.

## Consequences
Every adapter must carry scope. Hosts supply durable transactions, replay storage and delivery controls. A persistent adapter must enforce the same generation check and bounded deletion as the memory implementation.
