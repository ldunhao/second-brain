---
title: Hybrid Search & Reciprocal Rank Fusion in RAG
domain: tech
tags: [rag, search, rrf, postgresql]
status: active
updated_at: 2026-11-10T10:00:00Z
---

# Hybrid Search & Reciprocal Rank Fusion in RAG

## Why Pure Vector Search Fails

Dense embeddings excel at semantic similarity and paraphrases, but often miss exact identifiers, error codes like `ECONNREFUSED`, model names, or specific product SKUs. Full-text lexical search (`tsvector` or BM25) solves exact matches cleanly.

## Reciprocal Rank Fusion (RRF)

Instead of normalizing incompatible cosine and BM25 scores directly, RRF fuses rankings with `1 / (k + rank)` where `k = 60` is a robust default constant. Documents that appear near the top of both lexical and vector candidate lists rise cleanly to position one.

See also [[pgvector-indexing]] and [[second-brain-design]].
