import { existsSync, readFileSync } from "node:fs";
import https from "node:https";
import path from "node:path";
import { NodeHttpHandler } from "@smithy/node-http-handler";
import type { AppConfig } from "./env.js";

export interface AwsClientBaseConfig {
  region: string;
  endpoint?: string;
  credentials?: {
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken?: string;
  };
  requestHandler?: NodeHttpHandler;
}

function parseSharedCredentialsIni(
  filePath: string,
): { accessKeyId: string; secretAccessKey: string; sessionToken?: string } | undefined {
  if (!existsSync(filePath)) return undefined;
  const content = readFileSync(filePath, "utf8");
  const accessMatch = /^\s*aws_access_key_id\s*=\s*(.+?)\s*$/m.exec(content);
  const secretMatch = /^\s*aws_secret_access_key\s*=\s*(.+?)\s*$/m.exec(content);
  const tokenMatch = /^\s*aws_session_token\s*=\s*(.+?)\s*$/m.exec(content);
  if (accessMatch?.[1] && secretMatch?.[1]) {
    return {
      accessKeyId: accessMatch[1],
      secretAccessKey: secretMatch[1],
      ...(tokenMatch?.[1] ? { sessionToken: tokenMatch[1] } : {}),
    };
  }
  return undefined;
}

export function buildAwsClientConfig(config: AppConfig): AwsClientBaseConfig {
  const base: AwsClientBaseConfig = {
    region: config.AWS_REGION,
  };

  if (config.AWS_ENDPOINT_URL) {
    base.endpoint = config.AWS_ENDPOINT_URL;
  }

  if (config.AWS_ACCESS_KEY_ID && config.AWS_SECRET_ACCESS_KEY) {
    base.credentials = {
      accessKeyId: config.AWS_ACCESS_KEY_ID,
      secretAccessKey: config.AWS_SECRET_ACCESS_KEY,
    };
  } else if (config.AWS_SHARED_CREDENTIALS_FILE) {
    const resolved = path.resolve(config.AWS_SHARED_CREDENTIALS_FILE);
    const parsed = parseSharedCredentialsIni(resolved);
    if (parsed) {
      base.credentials = parsed;
    }
  }

  if (config.AWS_CA_BUNDLE) {
    const resolvedCa = path.resolve(config.AWS_CA_BUNDLE);
    if (existsSync(resolvedCa)) {
      const ca = readFileSync(resolvedCa);
      base.requestHandler = new NodeHttpHandler({
        httpsAgent: new https.Agent({ ca, keepAlive: true }),
      });
    }
  }

  return base;
}
