import { UnrecoverableError, Worker } from "bullmq";
import { env } from "../config/env.js";
import { logger } from "../config/logger.js";
import { executeWorkflow } from "../engine/workflow-executor.js";
import {
  startExecution,
  completeExecution,
  failExecution,
  isExecutionCancelled,
  recordStepStart,
  recordStepComplete,
  recordStepFail,
  isValidExecutionId
} from "../execution/execution-service.js";
import {
  SCHEDULE_JOB_NAME,
  handleScheduledTick
} from "../schedule/schedule-service.js";

const connection = {
  host: env.redisHost,
  port: env.redisPort
};

export const workflowWorker = new Worker(
  "workflow-execution",

  async (job) => {
    logger.info({ jobId: job.id, jobName: job.name }, "Processing workflow job");

    if (job.name === SCHEDULE_JOB_NAME) {
      return await handleScheduledTick(job.data ?? {});
    }

    const { executionId, workflow, input } = job.data ?? {};

    if (!isValidExecutionId(executionId)) {
      throw new UnrecoverableError(
        `Missing or invalid execution ID for job ${job.id}`
      );
    }

    let executionStarted = false;
    let execution;

    try {
      execution = await startExecution(executionId);
      executionStarted = true;
    } catch (error) {
      if (error.message?.startsWith("Execution not found:")) {
        throw new UnrecoverableError(error.message);
      }

      throw error;
    }

    // Do not execute if cancelled before worker picked it up
    if (execution.status === "CANCELLED") {
      logger.info({ jobId: job.id, executionId }, "Execution already cancelled; skipping");
      return {
        executionId,
        status: "CANCELLED",
        stepsExecuted: 0
      };
    }

    const activeStepIds = new Map();

    try {
      const result = await executeWorkflow(workflow, input, {
        organizationId: execution.organizationId,
        isCancelled: () => isExecutionCancelled(executionId),
        onStepStart: async ({ nodeId, nodeType, attempt, input: stepInput }) => {
          const step = await recordStepStart({
            executionId,
            nodeId,
            nodeType,
            attempt,
            input: stepInput
          });
          activeStepIds.set(`${nodeId}:${attempt}`, step.id);
        },
        onStepComplete: async ({ nodeId, attempt, output, durationMs }) => {
          const key = `${nodeId}:${attempt}`;
          const idToUpdate = activeStepIds.get(key);
          if (idToUpdate) {
            activeStepIds.delete(key);
            await recordStepComplete(idToUpdate, { output, durationMs });
          }
        },
        onStepFail: async ({ nodeId, attempt, error, durationMs }) => {
          const key = `${nodeId}:${attempt}`;
          const idToUpdate = activeStepIds.get(key);
          if (idToUpdate) {
            activeStepIds.delete(key);
            await recordStepFail(idToUpdate, { error, durationMs });
          }
        }
      });

      if (result.status === "CANCELLED") {
        logger.info({ jobId: job.id, executionId }, "Workflow execution cancelled");
        return {
          executionId,
          status: "CANCELLED",
          stepsExecuted: result.executionLogs.length
        };
      }

      if (result.status === "FAILED") {
        throw new Error(result.error || "Workflow execution failed");
      }

      const output = {
        status: result.status,
        executionLogs: result.executionLogs
      };

      await completeExecution(executionId, output);

      logger.info({ jobId: job.id, executionId }, "Workflow completed");

      // Return only a minimal summary so raw execution context is not stored in Redis
      return {
        executionId,
        status: result.status,
        stepsExecuted: result.executionLogs.length
      };
    } catch (error) {
      const maxAttempts = job.opts.attempts ?? 1;
      const isFinalAttempt =
        job.attemptsMade + 1 >= maxAttempts ||
        error instanceof UnrecoverableError;

      if (executionStarted && isFinalAttempt) {
        await failExecution(executionId, error);
      }

      throw error;
    }
  },

  {
    connection,
    concurrency: env.workerConcurrency
  }
);

workflowWorker.on("completed", (job) => {
  logger.info({ jobId: job.id }, "Job completed successfully");
});

workflowWorker.on("failed", (job, error) => {
  const maxAttempts = job?.opts?.attempts ?? 1;
  const attempt = job?.attemptsMade ?? 0;

  logger.error(
    {
      jobId: job?.id,
      attempt,
      maxAttempts,
      err: error?.message || String(error ?? "Unknown error")
    },
    "Job failed"
  );
});
