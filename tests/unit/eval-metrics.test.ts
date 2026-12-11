import { describe, expect, it } from "vitest";
import {
  recallAtK,
  reciprocalRank,
  summarizeEvalMode,
  uniquePathsInRankOrder,
} from "../evals/metrics.js";

describe("RAG eval metrics", () => {
  it("deduplicates multiple chunks from the same note while preserving rank order", () => {
    expect(uniquePathsInRankOrder(["a.md", "a.md", "b.md", "a.md", "c.md"])).toEqual([
      "a.md",
      "b.md",
      "c.md",
    ]);
  });

  it("computes Recall@K and Reciprocal Rank accurately", () => {
    const retrieved = ["x.md", "a.md", "a.md", "b.md", "y.md"];
    expect(recallAtK(retrieved, ["a.md", "b.md"], 3)).toBe(1);
    expect(recallAtK(retrieved, ["a.md", "b.md"], 2)).toBe(0.5);
    expect(reciprocalRank(retrieved, ["a.md"])).toBe(0.5);
    expect(reciprocalRank(retrieved, ["missing.md"])).toBe(0);
  });

  it("aggregates MRR and Recall@K across queries", () => {
    const summary = summarizeEvalMode("hybrid", [
      {
        id: "q1",
        query: "test 1",
        expectedPaths: ["a.md"],
        retrievedPaths: ["a.md"],
        recallAt3: 1,
        recallAt5: 1,
        rr: 1,
        latencyMs: 10,
      },
      {
        id: "q2",
        query: "test 2",
        expectedPaths: ["b.md"],
        retrievedPaths: ["x.md", "b.md"],
        recallAt3: 1,
        recallAt5: 1,
        rr: 0.5,
        latencyMs: 20,
      },
    ]);

    expect(summary.recallAt3).toBe(1);
    expect(summary.mrr).toBe(0.75);
    expect(summary.avgLatencyMs).toBe(15);
    expect(summary.misses).toEqual([]);
  });
});
