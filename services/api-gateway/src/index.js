import crypto from "node:crypto";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import pinoHttp from "pino-http";
import { createProxyMiddleware } from "http-proxy-middleware";

import { env } from "./config/env.js";
import { logger } from "./config/logger.js";
import { prisma } from "@orkiva/database";

const app = express();

let isShuttingDown = false;

const attachRequestId = (req, res, next) => {
  const incoming = req.headers["x-request-id"];
  const requestId =
    typeof incoming === "string" &&
    incoming.trim().length > 0 &&
    incoming.trim().length <= 128
      ? incoming.trim()
      : crypto.randomUUID();

  req.id = requestId;
  req.headers["x-request-id"] = requestId;
  res.setHeader("x-request-id", requestId);
  next();
};

const UNTRUSTED_IDENTITY_HEADERS = [
  "x-user-id",
  "x-user-role",
  "x-user-email",
  "x-auth-user",
  "x-authenticated-user"
];

const stripUntrustedIdentityHeaders = (req, res, next) => {
  for (const header of UNTRUSTED_IDENTITY_HEADERS) {
    delete req.headers[header];
  }
  next();
};

const rewritePrefix = (prefix) => (path) => {
  if (path === "/" || path === "") {
    return prefix;
  }
  if (path.startsWith("/?")) {
    return `${prefix}${path.slice(1)}`;
  }
  return `${prefix}${path}`;
};

const createServiceProxy = (target, prefix) =>
  createProxyMiddleware({
    target,
    changeOrigin: true,
    proxyTimeout: 10000,
    timeout: 10000,
    pathRewrite: rewritePrefix(prefix),
    on: {
      error: (err, req, res) => {
        logger.error({ err, target, url: req.originalUrl }, "Proxy error");

        if (res && typeof res.status === "function" && !res.headersSent) {
          res.status(502).json({
            success: false,
            message: "Upstream service unavailable"
          });
        } else if (res && !res.headersSent && typeof res.writeHead === "function") {
          res.writeHead(502, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              success: false,
              message: "Upstream service unavailable"
            })
          );
        }
      }
    }
  });

const checkHttpService = async (url) => {
  try {
    const response = await fetch(`${url}/ready`, {
      signal: AbortSignal.timeout(3000)
    });
    return response.ok ? "up" : "down";
  } catch {
    return "down";
  }
};

const checkDatabase = async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return "up";
  } catch {
    return "down";
  }
};

// Assign or preserve x-request-id before logging and proxying
app.use(attachRequestId);

// Request logging
app.use(
  pinoHttp({
    logger,
    genReqId: (req) => req.id
  })
);

// Security headers
app.use(helmet());

// CORS using environment allowlist
app.use(
  cors({
    origin: (origin, callback) => {
      // Allow non-browser clients (curl, server-to-server) with no Origin header
      if (!origin || env.corsOrigins.includes(origin)) {
        callback(null, true);
        return;
      }

      const corsError = new Error("Origin not allowed by CORS");
      corsError.statusCode = 403;
      callback(corsError);
    },
    credentials: true
  })
);

// Root route
app.get("/", (req, res) => {
  res.json({
    message: "Welcome to Orkiva API Gateway",
    status: "running"
  });
});

// Liveness check (always 200 while process is alive)
app.get("/health", (req, res) => {
  res.status(200).json({
    success: true,
    status: "ok",
    service: env.serviceName
  });
});

// Readiness check (verifies backend services + database)
app.get("/ready", async (req, res) => {
  if (isShuttingDown) {
    return res.status(503).json({
      success: false,
      service: env.serviceName,
      status: "shutting_down"
    });
  }

  const [authService, workflowService, database] = await Promise.all([
    checkHttpService(env.authServiceUrl),
    checkHttpService(env.workflowServiceUrl),
    checkDatabase()
  ]);

  const checks = { authService, workflowService, database };
  const allReady = Object.values(checks).every((state) => state === "up");

  return res.status(allReady ? 200 : 503).json({
    success: allReady,
    service: env.serviceName,
    status: allReady ? "ready" : "not_ready",
    checks
  });
});

// Rate limiters
const apiLimiter = rateLimit({
  windowMs: env.rateLimitWindowMs,
  limit: env.rateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many requests, please try again later"
  }
});

const authLimiter = rateLimit({
  windowMs: env.rateLimitWindowMs,
  limit: env.authRateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many authentication attempts, please try again later"
  }
});

const webhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: env.webhookRateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many webhook requests, please try again later"
  }
});

// Strip untrusted identity headers before proxying
app.use("/api", stripUntrustedIdentityHeaders);

// Stricter rate limits for login & register and webhooks
app.use(["/api/auth/login", "/api/auth/register"], authLimiter);
app.use("/api/webhooks", webhookLimiter);

// General rate limit for all API routes
app.use("/api", apiLimiter);

// Reverse proxy routes (mounted before any body parser so streams stay intact)
app.use("/api/auth", createServiceProxy(env.authServiceUrl, "/auth"));
app.use(
  "/api/organizations",
  createServiceProxy(env.authServiceUrl, "/organizations")
);
app.use(
  "/api/workflows",
  createServiceProxy(env.workflowServiceUrl, "/workflows")
);
app.use(
  "/api/executions",
  createServiceProxy(env.workflowServiceUrl, "/executions")
);
app.use(
  "/api/webhooks",
  createServiceProxy(env.workflowServiceUrl, "/webhooks")
);
app.use(
  "/api/nodes",
  createServiceProxy(env.workflowServiceUrl, "/nodes")
);
app.use(
  "/api/credentials",
  createServiceProxy(env.workflowServiceUrl, "/credentials")
);
app.use(
  "/api/admin/connectors",
  createServiceProxy(env.workflowServiceUrl, "/admin/connectors")
);
app.use(
  "/api/connectors",
  createServiceProxy(env.workflowServiceUrl, "/connectors")
);

// 404 handler for unknown routes
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "Route not found"
  });
});

// Centralized error handler
app.use((err, req, res, next) => {
  if (err?.statusCode === 403) {
    return res.status(403).json({
      success: false,
      message: err.message
    });
  }

  req.log?.error({ err }, "Unhandled request error");

  return res.status(500).json({
    success: false,
    message: "Internal server error"
  });
});

// Start server
const server = app.listen(env.port, () => {
  logger.info(`${env.serviceName} running on port ${env.port}`);
});

const shutdown = (signal) => {
  if (isShuttingDown) {
    return;
  }

  isShuttingDown = true;
  logger.info(`${signal} received. Shutting down ${env.serviceName}...`);

  const forceExitTimer = setTimeout(() => {
    logger.error("Forced shutdown after timeout");
    process.exit(1);
  }, 10000);
  forceExitTimer.unref();

  server.close(async () => {
    let exitCode = 0;

    try {
      await prisma.$disconnect();
      logger.info("Database connection closed");
    } catch (error) {
      exitCode = 1;
      logger.error({ err: error }, "Error disconnecting database");
    }

    clearTimeout(forceExitTimer);
    logger.info(`${env.serviceName} shut down cleanly`);
    process.exit(exitCode);
  });

  if (typeof server.closeIdleConnections === "function") {
    server.closeIdleConnections();
  }
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
