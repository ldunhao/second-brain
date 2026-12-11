---
title: pgvector HNSW Indexing Notes
domain: tech
tags: [postgresql, pgvector, databases, rag]
status: active
updated_at: 2026-11-15T09:15:00Z
---

# pgvector HNSW Indexing Notes

## Vector vs Halfvec Limits

In PostgreSQL with `pgvector`, standard `vector` HNSW indexes support up to 2,000 dimensions. For higher-dimensional embeddings such as 2048 or 3072 dimensions, use `halfvec(D)` with `halfvec_cosine_ops`, which supports up to 4,000 dimensions while cutting memory footprint roughly in half.

## Query Tuning

Cosine distance uses the `<=>` operator (`1 - (embedding <=> query_vector)` yields cosine similarity). Combine `hnsw` with a `GIN` index on a stored `tsvector` column for single-database hybrid search.
