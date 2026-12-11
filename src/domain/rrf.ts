export interface VectorSearchCandidate {
  chunkId: string;
  notePath: string;
  noteTitle: string;
  domain: string;
  tags: string[];
  status: string;
  headingPath: string;
  chunkIndex: number;
  content: string;
  cosineSimilarity: number;
}

export interface FtsSearchCandidate {
  chunkId: string;
  notePath: string;
  noteTitle: string;
  domain: string;
  tags: string[];
  status: string;
  headingPath: string;
  chunkIndex: number;
  content: string;
  ftsScore: number;
}

export interface FusedSearchHit {
  chunkId: string;
  notePath: string;
  noteTitle: string;
  domain: string;
  tags: string[];
  status: string;
  headingPath: string;
  chunkIndex: number;
  content: string;
  rrfScore: number;
  vectorRank: number | null;
  cosineSimilarity: number | null;
  ftsRank: number | null;
  ftsScore: number | null;
}

export interface RrfOptions {
  k?: number;
  limit?: number;
  vectorWeight?: number;
  ftsWeight?: number;
}

export function fuseReciprocalRank(
  vectorCandidates: VectorSearchCandidate[],
  ftsCandidates: FtsSearchCandidate[],
  options: RrfOptions = {},
): FusedSearchHit[] {
  const k = options.k ?? 60;
  const limit = options.limit ?? 5;
  const vectorWeight = options.vectorWeight ?? 1;
  const ftsWeight = options.ftsWeight ?? 1;

  const byChunkId = new Map<string, FusedSearchHit>();

  vectorCandidates.forEach((cand, idx) => {
    const rank = idx + 1;
    const score = vectorWeight * (1 / (k + rank));
    byChunkId.set(cand.chunkId, {
      chunkId: cand.chunkId,
      notePath: cand.notePath,
      noteTitle: cand.noteTitle,
      domain: cand.domain,
      tags: cand.tags,
      status: cand.status,
      headingPath: cand.headingPath,
      chunkIndex: cand.chunkIndex,
      content: cand.content,
      rrfScore: score,
      vectorRank: rank,
      cosineSimilarity: cand.cosineSimilarity,
      ftsRank: null,
      ftsScore: null,
    });
  });

  ftsCandidates.forEach((cand, idx) => {
    const rank = idx + 1;
    const score = ftsWeight * (1 / (k + rank));
    const existing = byChunkId.get(cand.chunkId);
    if (existing) {
      existing.rrfScore += score;
      existing.ftsRank = rank;
      existing.ftsScore = cand.ftsScore;
    } else {
      byChunkId.set(cand.chunkId, {
        chunkId: cand.chunkId,
        notePath: cand.notePath,
        noteTitle: cand.noteTitle,
        domain: cand.domain,
        tags: cand.tags,
        status: cand.status,
        headingPath: cand.headingPath,
        chunkIndex: cand.chunkIndex,
        content: cand.content,
        rrfScore: score,
        vectorRank: null,
        cosineSimilarity: null,
        ftsRank: rank,
        ftsScore: cand.ftsScore,
      });
    }
  });

  return Array.from(byChunkId.values())
    .sort((a, b) => {
      if (b.rrfScore !== a.rrfScore) return b.rrfScore - a.rrfScore;
      const aSim = a.cosineSimilarity ?? -1;
      const bSim = b.cosineSimilarity ?? -1;
      if (bSim !== aSim) return bSim - aSim;
      return a.notePath.localeCompare(b.notePath);
    })
    .slice(0, limit);
}
