
import {
  workflowSchema,
  getExecutionOrder
} from "./index.js";

const baseWorkflow = {
  schemaVersion: 1,
  name: "Order Processing",
  triggerNodeId: "A",

  nodes: [
    { id: "A", type: "trigger", name: "Receive Order", config: {} },
    { id: "B", type: "action", name: "Verify Payment", config: {} },
    { id: "C", type: "action", name: "Generate Invoice", config: {} },
    { id: "D", type: "action", name: "Send Email", config: {} }
  ],

  edges: [
    { id: "e1", source: "A", target: "B" },
    { id: "e2", source: "B", target: "C" },
    { id: "e3", source: "C", target: "D" }
  ]
};

let failedCount = 0;

function runValidTest(name, workflow) {
  const validation = workflowSchema.safeParse(workflow);

  if (!validation.success) {
    failedCount++;
    console.log(`FAIL - ${name}: Invalid workflow structure`);
    console.log(validation.error.issues);
    return;
  }

  try {
    const result = getExecutionOrder(validation.data);

    console.log(`PASS - ${name}`);
    console.log("Execution order:", result.executionOrder.join(" -> "));
  } catch (error) {
    failedCount++;
    console.log(`FAIL - ${name}: ${error.message}`);
  }
}

function runCycleTest(name, workflow) {
  const validation = workflowSchema.safeParse(workflow);

  if (!validation.success) {
    failedCount++;
    console.log(`FAIL - ${name}: Invalid workflow structure`);
    console.log(validation.error.issues);
    return;
  }

  try {
    getExecutionOrder(validation.data);

    // If no error is thrown, cycle detection failed.
    failedCount++;
    console.log(`FAIL - ${name}: Cycle was not detected`);
  } catch (error) {
    if (error.message === "Cycle detected in workflow") {
      console.log(`PASS - ${name}`);
      console.log(error.message);
    } else {
      failedCount++;
      console.log(`FAIL - ${name}: ${error.message}`);
    }
  }
}

// Test 1: Simple linear workflow
runValidTest("Linear workflow", baseWorkflow);

// Test 2: Branching workflow
const branchingWorkflow = {
  ...baseWorkflow,
  edges: [
    { id: "e1", source: "A", target: "B" },
    { id: "e2", source: "A", target: "C" },
    { id: "e3", source: "B", target: "D" },
    { id: "e4", source: "C", target: "D" }
  ]
};

runValidTest("Branching workflow", branchingWorkflow);

// Test 3: Circular workflow
const circularWorkflow = {
  ...baseWorkflow,
  edges: [
    { id: "e1", source: "A", target: "B" },
    { id: "e2", source: "B", target: "C" },
    { id: "e3", source: "C", target: "A" },
    { id: "e4", source: "C", target: "D" }
  ]
};

runCycleTest("Circular workflow", circularWorkflow);

// Test 4: Self connection
const selfConnection = {
  ...baseWorkflow,
  edges: [
    { id: "e1", source: "A", target: "A" }
  ]
};

runCycleTest("Self connection", selfConnection);

// Test 5: Edge referencing missing node throws clear error
const missingEdgeNode = {
  ...baseWorkflow,
  edges: [{ id: "e1", source: "A", target: "MISSING" }]
};

try {
  getExecutionOrder(missingEdgeNode);
  failedCount++;
  console.log("FAIL - Missing edge target: expected an error");
} catch (error) {
  if (error.message.includes("does not exist")) {
    console.log("PASS - Missing edge target throws clear error");
  } else {
    failedCount++;
    console.log(`FAIL - Missing edge target: unexpected error: ${error.message}`);
  }
}

console.log("\n===== DAG TESTING COMPLETED =====");

if (failedCount > 0) {
  process.exitCode = 1;
}
