---
title: SecondBrain Architecture Decisions
domain: projects
tags: [second-brain, mcp, rag, aws-emulator]
status: active
updated_at: 2026-12-06T20:00:00Z
---

# SecondBrain Architecture Decisions

## Two-Process Runtime Topology

Local AI clients like Claude Code, Antigravity, and Orca each spawn their own `stdio` MCP process. Separating the single background `worker` (OS filesystem watcher plus SQS consumer) from the stateless `mcp-server` avoids duplicate watchers and indexing races.

## Echo-Loop Suppression

When `write_note` writes a file to `VAULT_PATH`, `chokidar` immediately receives an `inotify` event. Recording the SHA-256 hash in `sync_state` before writing lets the watcher recognize and skip its own echo.

Related: [[rag-hybrid-search]] and [[hexagonal-architecture]].
