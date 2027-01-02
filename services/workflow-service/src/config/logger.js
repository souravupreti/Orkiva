import pino from "pino";
import { env } from "./env.js";

const REDACT_PATHS = [
  "password",
  "passwordHash",
  "secret",
  "token",
  "authToken",
  "accountSid",
  "account_sid",
  "apiKey",
  "accessToken",
  "refreshToken",
  "authorization",
  "Authorization",
  "cookie",
  "JWT_SECRET",
  "DATABASE_URL",
  "CREDENTIALS_ENCRYPTION_KEY",
  "credentialsEncryptionKey",
  "encryptedData",
  "authTag",
  "*.password",
  "*.passwordHash",
  "*.secret",
  "*.token",
  "*.authToken",
  "*.accountSid",
  "*.account_sid",
  "*.apiKey",
  "*.accessToken",
  "*.refreshToken",
  "*.authorization",
  "*.Authorization",
  "*.cookie",
  "*.JWT_SECRET",
  "*.DATABASE_URL",
  '*.["x-webhook-secret"]',
  '*.["x-goog-api-key"]',
  "req.headers.authorization",
  "req.headers.cookie",
  'req.headers["x-webhook-secret"]',
  'req.headers["x-goog-api-key"]',
  "headers.authorization",
  "headers.cookie",
  'headers["x-webhook-secret"]',
  'headers["x-goog-api-key"]'
];

export const logger = pino({
  level: env.logLevel,
  base: { service: env.serviceName },
  redact: {
    paths: REDACT_PATHS,
    censor: "[REDACTED]"
  }
});
