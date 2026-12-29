import { workflowQueue } from "./workflow-queue.js";

export const getWorkflowJobStatus = async (jobId) => {
  const job = await workflowQueue.getJob(jobId);

  if (!job) {
    return {
      found: false,
      message: "Workflow job not found"
    };
  }

  const state = await job.getState();

  return {
    found: true,
    jobId: job.id,
    status: state,
    result: job.returnvalue,
    attemptsMade: job.attemptsMade,
    failedReason: job.failedReason
  };
};