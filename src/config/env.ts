import { existsSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

let envLoaded = false;

export function loadDotEnv(cwd = process.cwd()): void {
  if (envLoaded) return;
  envLoaded = true;
  const envFile = path.join(cwd, ".env");
  if (existsSync(envFile) && typeof process.loadEnvFile === "function") {
    try {
      process.loadEnvFile(envFile);
    } catch {
      // Ignore if already loaded or unreadable
    }
  }
}

const envSchema = z.object({
  VAULT_PATH: z.string().min(1).default("./.local-vault"),
  DEFAULT_NAMESPACE: z.string().min(1).default("default"),

  DATABASE_URL: z
    .string()
    .min(1)
    .default("postgresql://secondbrain:secondbrain@localhost:5432/secondbrain"),

  STORAGE_ADAPTER: z.enum(["aws-s3"]).default("aws-s3"),
  QUEUE_ADAPTER: z.enum(["aws-sqs"]).default("aws-sqs"),
  EMBEDDING_ADAPTER: z.enum(["openrouter", "fake"]).default("openrouter"),

  AWS_REGION: z.string().min(1).default("us-east-1"),
  AWS_ENDPOINT_URL: z.string().optional().transform((v) => (v?.trim() ? v.trim() : undefined)),
  AWS_CA_BUNDLE: z.string().optional().transform((v) => (v?.trim() ? v.trim() : undefined)),
  AWS_SHARED_CREDENTIALS_FILE: z
    .string()
    .optional()
    .transform((v) => (v?.trim() ? v.trim() : undefined)),
  AWS_ACCESS_KEY_ID: z.string().optional().transform((v) => (v?.trim() ? v.trim() : undefined)),
  AWS_SECRET_ACCESS_KEY: z
    .string()
    .optional()
    .transform((v) => (v?.trim() ? v.trim() : undefined)),
  S3_BUCKET: z.string().min(1).default("second-brain-notes"),
  SQS_QUEUE_NAME: z.string().min(1).default("second-brain-index-jobs"),

  OPENROUTER_API_KEY: z.string().optional().transform((v) => (v?.trim() ? v.trim() : undefined)),
  OPENROUTER_BASE_URL: z.string().url().default("https://openrouter.ai/api/v1"),
  EMBEDDING_MODEL: z.string().min(1).default("nvidia/nemotron-3.5-embed-1b:free"),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().max(4000).default(2048),
  EMBEDDING_BATCH_SIZE: z.coerce.number().int().positive().max(128).default(16),

  CHUNK_MAX_CHARS: z.coerce.number().int().positive().default(1500),
  CHUNK_OVERLAP_CHARS: z.coerce.number().int().nonnegative().default(200),
  RRF_K: z.coerce.number().int().positive().default(60),

  MCP_HTTP_HOST: z.string().min(1).default("127.0.0.1"),
  MCP_HTTP_PORT: z.coerce.number().int().positive().max(65535).default(3333),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(overrides: Partial<Record<string, string | undefined>> = {}): AppConfig {
  loadDotEnv();
  const merged = { ...process.env, ...overrides };
  return envSchema.parse(merged);
}
