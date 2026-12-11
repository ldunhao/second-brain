import type { EmbeddingPort } from "../../ports/index.js";

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Deterministic offline embedding adapter using signed feature hashing over
 * normalized words and character 3-grams. Useful for unit/integration tests
 * and offline development without requiring an API key.
 */
export class FakeEmbeddingAdapter implements EmbeddingPort {
  public readonly modelId: string;
  private readonly dimensions: number;

  constructor(dimensions = 2048, modelId = "fake/deterministic-hash-v1") {
    this.dimensions = dimensions;
    this.modelId = modelId;
  }

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((text) => this.embedOne(text));
  }

  private embedOne(text: string): number[] {
    const vec = new Float64Array(this.dimensions);
    const tokens = text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
      .split(/\s+/)
      .filter((t) => t.length >= 2);

    const features: { key: string; weight: number }[] = [];
    for (const token of tokens) {
      features.push({ key: `w:${token}`, weight: 2.0 });
      if (token.length >= 4) {
        for (let i = 0; i <= token.length - 3; i += 1) {
          features.push({ key: `g:${token.slice(i, i + 3)}`, weight: 0.5 });
        }
      }
    }

    if (features.length === 0) {
      vec[0] = 1;
      return Array.from(vec);
    }

    for (const feature of features) {
      const h = fnv1a32(feature.key);
      const idx = h % this.dimensions;
      const sign = (h & 1) === 0 ? 1 : -1;
      vec[idx] = (vec[idx] ?? 0) + sign * feature.weight;
    }

    let normSq = 0;
    for (let i = 0; i < this.dimensions; i += 1) {
      const v = vec[i] ?? 0;
      normSq += v * v;
    }
    const norm = Math.sqrt(normSq) || 1;
    const out = new Array<number>(this.dimensions);
    for (let i = 0; i < this.dimensions; i += 1) {
      out[i] = Number(((vec[i] ?? 0) / norm).toFixed(6));
    }
    return out;
  }
}
