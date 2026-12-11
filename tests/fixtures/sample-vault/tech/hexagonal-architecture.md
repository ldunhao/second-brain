---
title: Hexagonal Architecture (Ports & Adapters)
domain: tech
tags: [architecture, hexagonal, typescript, clean-code]
status: active
updated_at: 2026-11-12T14:30:00Z
---

# Hexagonal Architecture (Ports & Adapters)

## Core Principle

Keep business rules and domain logic in the center with zero imports from cloud SDKs, databases, or HTTP frameworks. External systems talk to the core through explicit interfaces called **Ports**, implemented by swappable **Adapters**.

## Practical Benefits for Cloud Portability

By placing `StoragePort` and `QueuePort` between use cases and infrastructure, migrating from Amazon S3 and SQS to Cloudflare R2 and Queues becomes an adapter swap in the composition root rather than a rewrite of application logic.
