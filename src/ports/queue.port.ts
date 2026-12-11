export interface IndexJobMessage {
  type: "upsert" | "delete";
  namespace: string;
  path: string;
  contentHash?: string;
  enqueuedAt: string;
}

export interface QueuedMessage<T = IndexJobMessage> {
  id: string;
  receiptHandle: string;
  body: T;
}

export interface QueuePort {
  ensureReady(): Promise<void>;
  enqueue(message: IndexJobMessage): Promise<void>;
  receive(maxMessages: number, waitTimeSeconds: number): Promise<QueuedMessage<IndexJobMessage>[]>;
  ack(receiptHandle: string): Promise<void>;
}
