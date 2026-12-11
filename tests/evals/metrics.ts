export interface QueryEvalResult {
  id: string;
  query: string;
  expectedPaths: string[];
  retrievedPaths: string[];
  recallAt3: number;
  recallAt5: number;
  rr: number;
  latencyMs: number;
}

export interface EvalModeSummary {
  mode: "fts" | "vector" | "hybrid";
  queries: number;
  recallAt3: number;
  recallAt5: number;
  mrr: number;
  avgLatencyMs: number;
  misses: { id: string; query: string; expected: string[]; top3: string[] }[];
}

export function uniquePathsInRankOrder(chunkPaths: string[]): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const p of chunkPaths) {
    if (!seen.has(p)) {
      seen.add(p);
      ordered.push(p);
    }
  }
  return ordered;
}

export function recallAtK(
  retrievedChunkPaths: string[],
  expectedPaths: string[],
  k: number,
): number {
  if (expectedPaths.length === 0) return 1;
  const topK = new Set(uniquePathsInRankOrder(retrievedChunkPaths).slice(0, k));
  let hits = 0;
  for (const expected of expectedPaths) {
    if (topK.has(expected)) hits += 1;
  }
  return hits / expectedPaths.length;
}

export function reciprocalRank(
  retrievedChunkPaths: string[],
  expectedPaths: string[],
): number {
  const expectedSet = new Set(expectedPaths);
  const rankedPaths = uniquePathsInRankOrder(retrievedChunkPaths);
  for (let i = 0; i < rankedPaths.length; i += 1) {
    if (expectedSet.has(rankedPaths[i]!)) {
      return 1 / (i + 1);
    }
  }
  return 0;
}

export function summarizeEvalMode(
  mode: "fts" | "vector" | "hybrid",
  results: QueryEvalResult[],
): EvalModeSummary {
  const n = results.length || 1;
  const recallAt3 = results.reduce((acc, r) => acc + r.recallAt3, 0) / n;
  const recallAt5 = results.reduce((acc, r) => acc + r.recallAt5, 0) / n;
  const mrr = results.reduce((acc, r) => acc + r.rr, 0) / n;
  const avgLatencyMs = results.reduce((acc, r) => acc + r.latencyMs, 0) / n;

  const misses = results
    .filter((r) => r.recallAt3 < 1)
    .map((r) => ({
      id: r.id,
      query: r.query,
      expected: r.expectedPaths,
      top3: uniquePathsInRankOrder(r.retrievedPaths).slice(0, 3),
    }));

  return {
    mode,
    queries: results.length,
    recallAt3,
    recallAt5,
    mrr,
    avgLatencyMs,
    misses,
  };
}
