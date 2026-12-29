
import { addWorkflowJob } from "./queue/workflow-producer.js";


const workflow = {
  schemaVersion: 1,
  name: "Background Test Workflow",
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
        message: "{{trigger.customerName}}"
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

const input = {
  customerName: "Rahul"
};

console.log("Adding workflow job...");

const job = await addWorkflowJob(workflow, input);

console.log("Job added successfully!");
console.log("Job ID:", job.jobId);
console.log(job.message);
