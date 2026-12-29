
import { addWorkflowJob } from "./queue/workflow-producer.js";
import { getWorkflowJobStatus } from "./queue/workflow-status.js";

const workflow = {
  schemaVersion: 1,
  name: "Status Test Workflow",
  triggerNodeId: "trigger-1",

  nodes: [
    {
      id: "trigger-1",
      type: "trigger.manual",
      name: "Manual Trigger",
      config: {}
    },
    {
      id: "action-1",
      type: "action.log",
      name: "Log Customer",
      config: {
        message: "Hello Orkiva"
      }
    }
  ],

  edges: [
    {
      id: "edge-1",
      source: "trigger-1",
      target: "action-1"
    }
  ]
};

const job = await addWorkflowJob(workflow, {});

console.log("Created Job ID:", job.jobId);

// Check status after a short delay to allow processing
await new Promise(resolve => setTimeout(resolve, 2000));

const status = await getWorkflowJobStatus(job.jobId);

console.log("\n===== WORKFLOW JOB STATUS =====");
console.log(status);
