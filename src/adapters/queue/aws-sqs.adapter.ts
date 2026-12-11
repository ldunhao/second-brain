import {
  CreateQueueCommand,
  DeleteMessageCommand,
  GetQueueUrlCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
} from "@aws-sdk/client-sqs";
import { buildAwsClientConfig } from "../../config/aws-client.js";
import type { AppConfig } from "../../config/env.js";
import type { IndexJobMessage, QueuedMessage, QueuePort } from "../../ports/index.js";

export class AwsSqsQueueAdapter implements QueuePort {
  private readonly client: SQSClient;
  private readonly queueName: string;
  private queueUrl: string | null = null;

  constructor(config: AppConfig) {
    const base = buildAwsClientConfig(config);
    this.client = new SQSClient(base);
    this.queueName = config.SQS_QUEUE_NAME;
  }

  async ensureReady(): Promise<void> {
    if (this.queueUrl) return;
    try {
      const existing = await this.client.send(
        new GetQueueUrlCommand({ QueueName: this.queueName }),
      );
      if (existing.QueueUrl) {
        this.queueUrl = existing.QueueUrl;
        return;
      }
    } catch {
      // Queue does not exist yet
    }

    const created = await this.client.send(
      new CreateQueueCommand({ QueueName: this.queueName }),
    );
    if (!created.QueueUrl) {
      throw new Error(`Failed to resolve SQS QueueUrl for "${this.queueName}".`);
    }
    this.queueUrl = created.QueueUrl;
  }

  private async getQueueUrl(): Promise<string> {
    if (!this.queueUrl) {
      await this.ensureReady();
    }
    return this.queueUrl!;
  }

  async enqueue(message: IndexJobMessage): Promise<void> {
    const url = await this.getQueueUrl();
    await this.client.send(
      new SendMessageCommand({
        QueueUrl: url,
        MessageBody: JSON.stringify(message),
      }),
    );
  }

  async receive(
    maxMessages: number,
    waitTimeSeconds: number,
  ): Promise<QueuedMessage<IndexJobMessage>[]> {
    const url = await this.getQueueUrl();
    const response = await this.client.send(
      new ReceiveMessageCommand({
        QueueUrl: url,
        MaxNumberOfMessages: Math.min(10, Math.max(1, maxMessages)),
        WaitTimeSeconds: Math.min(20, Math.max(0, waitTimeSeconds)),
      }),
    );

    const results: QueuedMessage<IndexJobMessage>[] = [];
    for (const msg of response.Messages ?? []) {
      if (!msg.Body || !msg.ReceiptHandle) continue;
      results.push({
        id: msg.MessageId ?? msg.ReceiptHandle,
        receiptHandle: msg.ReceiptHandle,
        body: JSON.parse(msg.Body) as IndexJobMessage,
      });
    }
    return results;
  }

  async ack(receiptHandle: string): Promise<void> {
    const url = await this.getQueueUrl();
    await this.client.send(
      new DeleteMessageCommand({
        QueueUrl: url,
        ReceiptHandle: receiptHandle,
      }),
    );
  }
}
