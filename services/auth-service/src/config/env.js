import dotenv from "dotenv";
import { fileURLToPath } from "node:url";

const envPath = fileURLToPath(
  new URL("../../../../.env", import.meta.url)
);

dotenv.config({ path: envPath });

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is missing");
}

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  throw new Error("JWT_SECRET must contain at least 32 characters");
}

const refreshDays = Number(process.env.REFRESH_TOKEN_EXPIRES_IN_DAYS || 7);

if (!Number.isInteger(refreshDays) || refreshDays < 1 || refreshDays > 90) {
  throw new Error("REFRESH_TOKEN_EXPIRES_IN_DAYS must be an integer between 1 and 90");
}

export const env = {
  port: Number(process.env.AUTH_PORT || 3001),
  serviceName: "auth-service",
  nodeEnv: process.env.NODE_ENV || "development",
  logLevel: process.env.LOG_LEVEL || "info",
  databaseUrl: process.env.DATABASE_URL,
  jwtSecret: process.env.JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "15m",
  refreshTokenExpiresInDays: refreshDays
};