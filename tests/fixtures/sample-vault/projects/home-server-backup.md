---
title: Home Server Backup Strategy
domain: projects
tags: [homelab, backups, docker, linux]
status: active
updated_at: 2026-10-20T18:00:00Z
---

# Home Server Backup Strategy

## 3-2-1 Rule

Keep three copies of critical data across two different media, with at least one encrypted off-site copy. Nightly `restic` snapshots run at 03:00 via systemd timers and prune snapshots older than 30 days.

## Docker Volumes

Stop or quiesce PostgreSQL containers using `pg_dumpall` before archiving volume directories so backups never capture half-written WAL segments.
