
import { workflowQueue } from "./workflow-queue.js";
import { logger } from "../config/logger.js";
import {
  createExecution,
  failExecution,
  isValidExecutionId
} from "../execution/execution-service.js";

export const addWorkflowJob = async (workflow, input = {}, metadata = {}) => {
  let executionId = metadata.executionId;
  let createdNewExecution = false;

  if (executionId !== undefined) {
    if (!isValidExecutionId(executionId)) {
      throw new Error(`Invalid execution ID: ${executionId}`);
    }
  } else {
    const execution = await createExecution({
      workflowId: metadata.workflowId,
      organizationId: metadata.organizationId,
      triggeredById: metadata.triggeredById,
      input
    });

    executionId = execution.id;
    createdNewExecution = true;
  }

  try {
    const job = await workflowQueue.add(
      "execute-workflow",
      { executionId, workflow, input },
      {
        jobId: executionId,
        attempts: 3,
        backoff: {
          type: "exponential",
          delay: 2000
        },

        // Keep completed jobs for 1 hour (up to 1000 jobs)
        removeOnComplete: {
          age: 3600,
          count: 1000
        },

        // Keep failed jobs for 24 hours (up to 5000 jobs)
        removeOnFail: {
          age: 86400,
          count: 5000
        }
      }
    );

    return {
      executionId,
      jobId: job.id,
      message: "Workflow added to execution queue"
    };
  } catch (error) {
    // Avoid leaving an orphaned PENDING record if enqueueing fails
    if (createdNewExecution) {
      await failExecution(executionId, error).catch((dbError) => {
        logger.error(
          { executionId, err: dbError },
          "Failed to mark execution as FAILED after queue error"
        );
      });
    }

    throw error;
  }
};
