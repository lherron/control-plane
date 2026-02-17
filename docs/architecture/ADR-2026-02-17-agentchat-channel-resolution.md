# ADR: Control Plane Delegates Agentchat Channel Resolution

## Status
Accepted - February 17, 2026

## Context
Control Plane writes mirrored and internal agentchat records into the repo-local `./.agentchat/chat.db`.

Historically, Control Plane derived channels from `projectId` (`canonicalProjectChannel(projectId)`), while other agentchat producers/consumers (CLI/TUI) used agentchat config resolution (`--channel` > `AGENTCHAT_CHANNEL` > `.agentchat/config.toml` > default `main`).

That mismatch caused split visibility inside the same DB (for example, mirrored Discord traffic in `main` but project API reads from `control-plane`).

## Decision
Control Plane now delegates channel selection to agentchat's exported resolver (`resolveConfigOrThrow` from `@agentchat/shared`) and injects that resolved channel into agentchat bridge operations.

Control Plane no longer implements its own channel-resolution policy for production writes/reads.

## Consequences
1. Channel behavior is now consistent with agentchat CLI/TUI behavior.
2. Project isolation is delegated to local directory boundaries (repo-local `.agentchat` DB), not per-project channel derivation inside Control Plane.
3. If we move to a single shared DB across projects in the future, this ADR must be revisited to re-introduce explicit multi-project channel partitioning or equivalent tenancy boundaries.
