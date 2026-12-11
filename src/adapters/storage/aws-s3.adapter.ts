import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { buildAwsClientConfig } from "../../config/aws-client.js";
import type { AppConfig } from "../../config/env.js";
import type { StoragePort } from "../../ports/index.js";

export class AwsS3StorageAdapter implements StoragePort {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: AppConfig) {
    const base = buildAwsClientConfig(config);
    this.client = new S3Client({
      ...base,
      forcePathStyle: Boolean(config.AWS_ENDPOINT_URL),
    });
    this.bucket = config.S3_BUCKET;
  }

  async ensureReady(): Promise<void> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch {
      try {
        await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
      } catch (err) {
        const name = (err as { name?: string }).name ?? "";
        if (name !== "BucketAlreadyOwnedByYou" && name !== "BucketAlreadyExists") {
          throw err;
        }
      }
    }
  }

  async putObject(key: string, body: string, contentHash: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: "text/markdown; charset=utf-8",
        Metadata: {
          "content-hash": contentHash,
        },
      }),
    );
  }

  async getObject(key: string): Promise<string | null> {
    try {
      const response = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
      );
      if (!response.Body) return null;
      return await response.Body.transformToString("utf8");
    } catch (err) {
      const code = (err as { name?: string; $metadata?: { httpStatusCode?: number } });
      if (code.name === "NoSuchKey" || code.$metadata?.httpStatusCode === 404) {
        return null;
      }
      throw err;
    }
  }

  async deleteObject(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
    );
  }
}
