
import { addWorkflowJob } from "./queue/workflow-producer.js";
import { getWorkflowJobStatus } from "./queue/workflow-status.js";

const invalidWorkflow = {
  schemaVersion: 1,
  name: "Invalid Workflow",
  triggerNodeId: "trigger-1",

  nodes: [
    {
      id: "trigger-1",
      type: "trigger.unknown",
      name: "Unknown Trigger",
      config: {}
    }
  ],

  edges: []
};

console.log("Adding invalid workflow job...");

const job = await addWorkflowJob(invalidWorkflow, {});

console.log("Job ID:", job.jobId);

// Check the job status periodically
for (let i = 1; i <= 20; i++) {
  await new Promise(resolve => setTimeout(resolve, 1000));

  const status = await getWorkflowJobStatus(job.jobId);

  console.log(
    `Check ${i}: Status = ${status.status}, Attempts = ${
      status.attemptsMade
    }`
  );

  if (status.status === "failed") {
    console.log("\n===== FINAL FAILED JOB =====");
    console.log(status);
    break;
  }
}
