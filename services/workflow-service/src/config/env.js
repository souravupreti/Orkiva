import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import { parseEncryptionKey } from "../security/credentials-crypto.js";

const envPath = fileURLToPath(
  new URL("../../../../.env", import.meta.url)
);

dotenv.config({ path: envPath });

const requiredVariables = [
  "DATABASE_URL",
  "REDIS_HOST",
  "REDIS_PORT",
  "JWT_SECRET",
  "CREDENTIALS_ENCRYPTION_KEY"
];

for (const variable of requiredVariables) {
  if (!process.env[variable]) {
    throw new Error(`Missing environment variable: ${variable}`);
  }
}

if (process.env.JWT_SECRET.length < 32) {
  throw new Error("JWT_SECRET must contain at least 32 characters");
}

const redisPort = Number(process.env.REDIS_PORT);

if (!Number.isInteger(redisPort) || redisPort < 1 || redisPort > 65535) {
  throw new Error("REDIS_PORT must be a valid port number");
}

const port = Number(process.env.WORKFLOW_PORT || 3002);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("WORKFLOW_PORT must be a valid port number");
}

const workerConcurrency = Number(process.env.WORKER_CONCURRENCY || 1);

if (!Number.isInteger(workerConcurrency) || workerConcurrency < 1 || workerConcurrency > 50) {
  throw new Error("WORKER_CONCURRENCY must be an integer between 1 and 50");
}

const webhookIdempotencyTtlSeconds = Number(
  process.env.WEBHOOK_IDEMPOTENCY_TTL_SECONDS || 86400
);

if (
  !Number.isInteger(webhookIdempotencyTtlSeconds) ||
  webhookIdempotencyTtlSeconds < 1
) {
  throw new Error("WEBHOOK_IDEMPOTENCY_TTL_SECONDS must be a positive integer");
}

const credentialsEncryptionKey = parseEncryptionKey(
  process.env.CREDENTIALS_ENCRYPTION_KEY
);

export const env = {
  port,
  workerConcurrency,
  serviceName: "workflow-service",
  logLevel: process.env.LOG_LEVEL || "info",
  databaseUrl: process.env.DATABASE_URL,
  redisHost: process.env.REDIS_HOST,
  redisPort,
  jwtSecret: process.env.JWT_SECRET,
  credentialsEncryptionKey,
  allowPrivateWebhookTargets: process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS === "true",
  webhookIdempotencyTtlSeconds,
  defaultEmailFrom: process.env.EMAIL_FROM || "noreply@orkiva.local",
  smtpHost: process.env.SMTP_HOST || "",
  smtpUser: process.env.SMTP_USER || "",
  smtpPass: process.env.SMTP_PASS || ""
};
