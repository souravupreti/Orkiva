
import { workflowWorker } from "./queue/workflow-worker.js";
import { logger } from "./config/logger.js";
import { prisma } from "@orkiva/database";

let isShuttingDown = false;

const shutdown = async (signal) => {
  if (isShuttingDown) {
    return;
  }

  isShuttingDown = true;

  logger.info({ signal }, "Shutting down worker");

  let exitCode = 0;

  try {
    await workflowWorker.close();
    logger.info("Worker closed successfully");
  } catch (err) {
    exitCode = 1;
    logger.error({ err }, "Error while closing worker");
  }

  try {
    await prisma.$disconnect();
    logger.info("Database connection closed");
  } catch (err) {
    exitCode = 1;
    logger.error({ err }, "Error while disconnecting database");
  }

  process.exit(exitCode);
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

logger.info("Workflow worker is running");
