import { describe, expect, it } from "vitest";
import { fuseReciprocalRank } from "../../src/domain/rrf.js";

describe("Reciprocal Rank Fusion (RRF)", () => {
  it("promotes chunks ranked well in both vector and FTS lists and preserves diagnostics", () => {
    const base = {
      noteTitle: "Note",
      domain: "tech",
      tags: ["rag"],
      status: "active",
      headingPath: "Section",
      chunkIndex: 0,
      content: "chunk",
    };

    const fused = fuseReciprocalRank(
      [
        { ...base, chunkId: "a", notePath: "tech/a.md", cosineSimilarity: 0.91 },
        { ...base, chunkId: "b", notePath: "tech/b.md", cosineSimilarity: 0.85 },
      ],
      [
        { ...base, chunkId: "b", notePath: "tech/b.md", ftsScore: 0.7 },
        { ...base, chunkId: "c", notePath: "tech/c.md", ftsScore: 0.6 },
      ],
      { k: 60, limit: 5 },
    );

    // Chunk "b" appears in both lists: 1/62 + 1/61 > 1/61 alone
    expect(fused[0]?.chunkId).toBe("b");
    expect(fused[0]?.vectorRank).toBe(2);
    expect(fused[0]?.ftsRank).toBe(1);
    expect(fused[0]?.cosineSimilarity).toBe(0.85);
    expect(fused[0]?.ftsScore).toBe(0.7);
    expect(fused[0]?.rrfScore).toBeCloseTo(1 / 62 + 1 / 61, 10);

    expect(fused[1]?.chunkId).toBe("a");
    expect(fused[1]?.ftsRank).toBeNull();
    expect(fused[2]?.chunkId).toBe("c");
    expect(fused[2]?.vectorRank).toBeNull();
  });
});
