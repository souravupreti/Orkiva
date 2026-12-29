import pino from "pino";
import { env } from "./env.js";

const REDACT_PATHS = [
  "password",
  "passwordHash",
  "secret",
  "token",
  "accessToken",
  "refreshToken",
  "authorization",
  "cookie",
  "JWT_SECRET",
  "DATABASE_URL",
  "*.password",
  "*.passwordHash",
  "*.secret",
  "*.token",
  "*.accessToken",
  "*.refreshToken",
  "*.authorization",
  "*.cookie",
  "*.JWT_SECRET",
  "*.DATABASE_URL",
  '*.["x-webhook-secret"]',
  "req.headers.authorization",
  "req.headers.cookie",
  'req.headers["x-webhook-secret"]',
  "headers.authorization",
  "headers.cookie",
  'headers["x-webhook-secret"]'
];

export const logger = pino({
  level: env.logLevel,
  base: { service: env.serviceName },
  redact: {
    paths: REDACT_PATHS,
    censor: "[REDACTED]"
  }
});
