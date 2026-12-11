import type { EmbeddingPort } from "../../ports/index.js";

export interface OpenRouterEmbeddingOptions {
  apiKey: string;
  modelId: string;
  baseUrl?: string;
  batchSize?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  appUrl?: string;
  appTitle?: string;
}

interface OpenRouterEmbeddingResponse {
  data: { embedding: number[]; index: number }[];
  error?: { message?: string; code?: number };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class OpenRouterEmbeddingAdapter implements EmbeddingPort {
  public readonly modelId: string;
  private readonly apiKey: string;
  private readonly endpoint: string;
  private readonly batchSize: number;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly appUrl: string;
  private readonly appTitle: string;

  constructor(options: OpenRouterEmbeddingOptions) {
    if (!options.apiKey) {
      throw new Error(
        "OPENROUTER_API_KEY is required when EMBEDDING_ADAPTER=openrouter.",
      );
    }
    this.apiKey = options.apiKey;
    this.modelId = options.modelId;
    const base = (options.baseUrl ?? "https://openrouter.ai/api/v1").replace(/\/+$/, "");
    this.endpoint = `${base}/embeddings`;
    this.batchSize = options.batchSize ?? 16;
    this.maxRetries = options.maxRetries ?? 4;
    this.baseDelayMs = options.baseDelayMs ?? 1000;
    this.appUrl = options.appUrl ?? "https://github.com/second-brain";
    this.appTitle = options.appTitle ?? "SecondBrain MCP";
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];

    const allVectors: number[][] = [];
    for (let i = 0; i < texts.length; i += this.batchSize) {
      const batch = texts.slice(i, i + this.batchSize);
      const batchVectors = await this.embedBatchWithRetry(batch);
      allVectors.push(...batchVectors);
    }
    return allVectors;
  }

  private async embedBatchWithRetry(batch: string[]): Promise<number[][]> {
    let lastError: unknown;

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        const response = await fetch(this.endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            "Content-Type": "application/json",
            "HTTP-Referer": this.appUrl,
            "X-Title": this.appTitle,
          },
          body: JSON.stringify({
            model: this.modelId,
            input: batch,
          }),
        });

        if (response.status === 429 || response.status >= 500) {
          const retryAfterHeader = response.headers.get("retry-after");
          const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
          const delayMs = Number.isFinite(retryAfterSec)
            ? retryAfterSec * 1000
            : this.baseDelayMs * Math.pow(2, attempt);
          const errText = await response.text().catch(() => "");
          lastError = new Error(
            `OpenRouter embeddings HTTP ${response.status}: ${errText.slice(0, 300)}`,
          );
          if (attempt < this.maxRetries) {
            await sleep(delayMs);
            continue;
          }
          throw lastError;
        }

        if (!response.ok) {
          const errText = await response.text().catch(() => "");
          throw new Error(
            `OpenRouter embeddings failed with HTTP ${response.status}: ${errText.slice(0, 300)}`,
          );
        }

        const payload = (await response.json()) as OpenRouterEmbeddingResponse;
        if (payload.error) {
          throw new Error(`OpenRouter embeddings API error: ${payload.error.message ?? "unknown"}`);
        }

        const sorted = [...payload.data].sort((a, b) => a.index - b.index);
        if (sorted.length !== batch.length) {
          throw new Error(
            `OpenRouter embeddings count mismatch: expected ${batch.length}, got ${sorted.length}.`,
          );
        }

        return sorted.map((item) => item.embedding);
      } catch (err) {
        lastError = err;
        if (attempt < this.maxRetries) {
          await sleep(this.baseDelayMs * Math.pow(2, attempt));
          continue;
        }
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error(`OpenRouter embeddings failed: ${String(lastError)}`);
  }
}
