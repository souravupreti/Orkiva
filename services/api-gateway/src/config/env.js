import dotenv from "dotenv";
import { fileURLToPath } from "node:url";

const envPath = fileURLToPath(
  new URL("../../../../.env", import.meta.url)
);

dotenv.config({ path: envPath });

const requiredVariables = [
  "PORT",
  "SERVICE_NAME",
  "NODE_ENV",
  "DATABASE_URL"
];

for (const variable of requiredVariables) {
  if (!process.env[variable]) {
    throw new Error(`Missing environment variable: ${variable}`);
  }
}

const port = Number(process.env.PORT);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be a valid port number");
}

const parseServiceUrl = (name, value) => {
  try {
    return new URL(value).origin;
  } catch {
    throw new Error(`${name} must be a valid URL`);
  }
};

const parsePositiveInt = (name, rawValue, defaultValue) => {
  if (rawValue === undefined || rawValue === "") {
    return defaultValue;
  }

  const parsed = Number(rawValue);

  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer`);
  }

  return parsed;
};

const rawCorsOrigins =
  process.env.CORS_ORIGINS ??
  (process.env.NODE_ENV === "production"
    ? ""
    : "http://localhost:3000,http://localhost:5173");

const corsOrigins = rawCorsOrigins
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

export const env = {
  port,
  serviceName: process.env.SERVICE_NAME,
  nodeEnv: process.env.NODE_ENV,
  logLevel: process.env.LOG_LEVEL || "info",
  databaseUrl: process.env.DATABASE_URL,
  authServiceUrl: parseServiceUrl(
    "AUTH_SERVICE_URL",
    process.env.AUTH_SERVICE_URL || "http://127.0.0.1:3001"
  ),
  workflowServiceUrl: parseServiceUrl(
    "WORKFLOW_SERVICE_URL",
    process.env.WORKFLOW_SERVICE_URL || "http://127.0.0.1:3002"
  ),
  corsOrigins,
  rateLimitWindowMs: parsePositiveInt(
    "RATE_LIMIT_WINDOW_MS",
    process.env.RATE_LIMIT_WINDOW_MS,
    15 * 60 * 1000
  ),
  rateLimitMax: parsePositiveInt(
    "RATE_LIMIT_MAX",
    process.env.RATE_LIMIT_MAX,
    100
  ),
  authRateLimitMax: parsePositiveInt(
    "AUTH_RATE_LIMIT_MAX",
    process.env.AUTH_RATE_LIMIT_MAX,
    10
  ),
  webhookRateLimitMax: parsePositiveInt(
    "WEBHOOK_RATE_LIMIT_MAX",
    process.env.WEBHOOK_RATE_LIMIT_MAX,
    60
  )
};