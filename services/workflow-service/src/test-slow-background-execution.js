import { addWorkflowJob } from "./queue/workflow-producer.js";

const workflow = {
  schemaVersion: 1,
  name: "Slow Workflow Test",
  triggerNodeId: "trigger-1",

  nodes: [
    {
      id: "trigger-1",
      type: "trigger.manual",
      name: "Manual Trigger",
      config: {}
    },
    {
      id: "slow-1",
      type: "action.slow",
      name: "Slow Action",
      config: {}
    }
  ],

  edges: [
    {
      id: "edge-1",
      source: "trigger-1",
      target: "slow-1"
    }
  ]
};

const result = await addWorkflowJob(workflow, {});

console.log("Slow workflow submitted!");
console.log("Job ID:", result.jobId);