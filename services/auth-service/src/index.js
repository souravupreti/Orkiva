import crypto from "node:crypto";
import express from "express";
import pinoHttp from "pino-http";

import { env } from "./config/env.js";
import { logger } from "./config/logger.js";
import { prisma } from "@orkiva/database";
import authRoutes from "./routes/auth.routes.js";
import organizationRoutes from "./routes/organization.routes.js";

const app = express();

let isShuttingDown = false;

app.use((req, res, next) => {
  const incoming = req.headers["x-request-id"];
  const requestId =
    typeof incoming === "string" &&
    incoming.trim().length > 0 &&
    incoming.trim().length <= 128
      ? incoming.trim()
      : crypto.randomUUID();

  req.id = requestId;
  res.setHeader("x-request-id", requestId);
  next();
});

app.use(
  pinoHttp({
    logger,
    genReqId: (req) => req.id
  })
);

app.use(express.json());

app.get("/", (req, res) => {
  res.json({
    service: "Orkiva Auth Service",
    status: "running"
  });
});

app.get("/health", (req, res) => {
  res.status(200).json({
    success: true,
    status: "ok",
    service: env.serviceName
  });
});

app.get("/ready", async (req, res) => {
  if (isShuttingDown) {
    return res.status(503).json({
      success: false,
      service: env.serviceName,
      status: "shutting_down"
    });
  }

  let database = "down";
  let timer;
  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("DB readiness timeout")), 2000);
      })
    ]);
    database = "up";
  } catch {
    database = "down";
  } finally {
    clearTimeout(timer);
  }

  const allReady = database === "up";

  return res.status(allReady ? 200 : 503).json({
    success: allReady,
    service: env.serviceName,
    status: allReady ? "ready" : "not_ready",
    checks: { database }
  });
});

app.use("/auth", authRoutes);
app.use("/organizations", organizationRoutes);

app.use((err, req, res, next) => {
  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({
      success: false,
      message: "Invalid JSON payload"
    });
  }

  req.log?.error({ err }, "Unhandled request error");

  res.status(500).json({
    success: false,
    message: "Internal server error"
  });
});

const server = app.listen(env.port, () => {
  logger.info(`Auth Service running on port ${env.port}`);
});

function shutdown(signal) {
  if (isShuttingDown) {
    return;
  }

  isShuttingDown = true;
  logger.info({ signal }, "Shutting down auth-service");

  const forceExit = setTimeout(() => {
    logger.error("Forced shutdown after timeout");
    process.exit(1);
  }, 10000);
  forceExit.unref();

  server.close(async () => {
    try {
      await prisma.$disconnect();
      logger.info("Database connection closed");
    } catch (err) {
      logger.error({ err }, "Error disconnecting database");
    }
    clearTimeout(forceExit);
    process.exit(0);
  });

  if (typeof server.closeIdleConnections === "function") {
    server.closeIdleConnections();
  }
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
