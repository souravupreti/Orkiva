import crypto from "node:crypto";
import express from "express";
import pinoHttp from "pino-http";
import Redis from "ioredis";

import { env } from "./config/env.js";
import { logger } from "./config/logger.js";
import { closeRedisClient } from "./config/redis.js";
import { prisma } from "@orkiva/database";
import "./registry/register-builtins.js";
import { getAllNodes } from "./registry/node-registry.js";
import { workflowQueue } from "./queue/workflow-queue.js";
import workflowRoutes from "./routes/workflow.routes.js";
import executionRoutes from "./routes/execution.routes.js";
import webhookRoutes from "./routes/webhook.routes.js";
import credentialRoutes from "./routes/credential.routes.js";
import adminConnectorRoutes from "./routes/admin-connector.routes.js";
import { authenticate } from "./middleware/auth.middleware.js";
import { authorizeOrganization } from "./middleware/authorize-organization.js";
import { listConnectors } from "./connectors/connector-service.js";
import { previewConnectorExecution } from "./nodes/connector.node.js";

const app = express();

let isShuttingDown = false;

const checkDatabase = async () => {
  let timer;
  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("DB readiness timeout")), 2000);
      })
    ]);
    return "up";
  } catch {
    return "down";
  } finally {
    clearTimeout(timer);
  }
};

const checkRedis = async () => {
  const client = new Redis({
    host: env.redisHost,
    port: env.redisPort,
    lazyConnect: true,
    connectTimeout: 2000,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy: () => null
  });
  client.on("error", () => {});

  let timer;
  try {
    const pong = await Promise.race([
      (async () => {
        await client.connect();
        return await client.ping();
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Redis readiness timeout")), 2000);
      })
    ]);
    return pong === "PONG" ? "up" : "down";
  } catch {
    return "down";
  } finally {
    clearTimeout(timer);
    client.disconnect();
  }
};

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
    service: "Orkiva Workflow Service",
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

  const [database, redis] = await Promise.all([checkDatabase(), checkRedis()]);
  const checks = { database, redis };
  const allReady = database === "up" && redis === "up";

  return res.status(allReady ? 200 : 503).json({
    success: allReady,
    service: env.serviceName,
    status: allReady ? "ready" : "not_ready",
    checks
  });
});

app.get("/nodes", (req, res) => {
  const nodes = getAllNodes();
  res.status(200).json({
    success: true,
    count: nodes.length,
    nodes
  });
});

app.use("/workflows", workflowRoutes);
app.use("/executions", executionRoutes);
app.use("/webhooks", webhookRoutes);
app.use("/credentials", credentialRoutes);
app.use("/admin/connectors", adminConnectorRoutes);

// Read-only active connector catalog for workflow builders (all org roles)
app.get(
  "/connectors",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER", "VIEWER"),
  async (req, res, next) => {
    try {
      const connectors = await listConnectors({ activeOnly: true });
      return res.status(200).json({
        success: true,
        count: connectors.length,
        data: connectors
      });
    } catch (error) {
      next(error);
    }
  }
);

// Zero-side-effect dry-run preview for Connected App steps (secrets always redacted)
app.post(
  "/connectors/dry-run",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER"),
  async (req, res) => {
    try {
      const { slug, credentialId, config, sampleContext } = req.body ?? {};
      const preview = await previewConnectorExecution(
        {
          slug: typeof slug === "string" ? slug.trim() : "",
          credentialId:
            typeof credentialId === "string" && credentialId.trim()
              ? credentialId.trim()
              : undefined,
          config: config && typeof config === "object" && !Array.isArray(config) ? config : {}
        },
        sampleContext && typeof sampleContext === "object" && !Array.isArray(sampleContext)
          ? sampleContext
          : {},
        {
          organizationId: req.organizationId
        }
      );

      return res.status(200).json({
        success: true,
        data: preview
      });
    } catch (error) {
      return res.status(400).json({
        success: false,
        message: error?.message || "Dry run failed."
      });
    }
  }
);

app.use((err, req, res, next) => {
  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({
      success: false,
      message: "Invalid JSON payload"
    });
  }

  req.log?.error({ err }, "Unhandled request error");

  return res.status(500).json({
    success: false,
    message: "Internal server error"
  });
});

const server = app.listen(env.port, () => {
  logger.info(`Workflow Service running on port ${env.port}`);
});

const shutdown = (signal) => {
  if (isShuttingDown) {
    return;
  }

  isShuttingDown = true;
  logger.info({ signal }, "Shutting down workflow-service");

  const forceExit = setTimeout(() => {
    logger.error("Forced shutdown after timeout");
    process.exit(1);
  }, 10000);
  forceExit.unref();

  server.close(async () => {
    let exitCode = 0;

    try {
      await workflowQueue.close();
    } catch (err) {
      exitCode = 1;
      logger.error({ err }, "Error closing workflow queue");
    }

    try {
      await closeRedisClient();
    } catch (err) {
      exitCode = 1;
      logger.error({ err }, "Error closing redis client");
    }

    try {
      await prisma.$disconnect();
    } catch (err) {
      exitCode = 1;
      logger.error({ err }, "Error disconnecting database");
    }

    clearTimeout(forceExit);
    process.exit(exitCode);
  });

  if (typeof server.closeIdleConnections === "function") {
    server.closeIdleConnections();
  }
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
