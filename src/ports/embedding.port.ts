export interface EmbeddingPort {
  readonly modelId: string;
  embed(texts: string[]): Promise<number[][]>;
}
