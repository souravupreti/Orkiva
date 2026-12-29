
import { executeWorkflow } from "../src/engine/workflow-executor.js";

const workflow = {
  schemaVersion: 1,
  name: "Customer VIP Workflow",
  description: "Checks whether a customer is eligible for VIP status",

  triggerNodeId: "trigger-1",

  nodes: [
    {
      id: "trigger-1",
      type: "trigger.manual",
      name: "Manual Trigger",
      config: {}
    },
    {
      id: "condition-1",
      type: "condition.if",
      name: "Check Order Amount",
      config: {
        condition: {
          type: "rule",
          field: "trigger.orderAmount",
          comparison: "GREATER_THAN",
          value: 5000
        }
      }
    },
    {
      id: "action-vip",
      type: "action.log",
      name: "VIP Customer",
      config: {
        message: "{{trigger.customerName}}"
      }
    },
    {
      id: "action-regular",
      type: "action.log",
      name: "Regular Customer",
      config: {
        message: "Regular customer"
      }
    }
  ],

  edges: [
    {
      id: "edge-1",
      source: "trigger-1",
      target: "condition-1"
    },
    {
      id: "edge-2",
      source: "condition-1",
      sourceHandle: "true",
      target: "action-vip"
    },
    {
      id: "edge-3",
      source: "condition-1",
      sourceHandle: "false",
      target: "action-regular"
    }
  ]
};

// ==========================================
// TEST 1: TRUE BRANCH + DYNAMIC DATA MAPPING
// ==========================================

const trueResult = await executeWorkflow(workflow, {
  customerName: "Rahul",
  orderAmount: 6500
});

console.log("\n===== TRUE BRANCH TEST =====");
console.log("Status:", trueResult.status);

console.log(
  "Executed nodes:",
  trueResult.executionLogs.map(log => log.nodeId)
);

const vipActionLog = trueResult.executionLogs.find(
  log => log.nodeId === "action-vip"
);

const dynamicMappingPassed =
  vipActionLog?.output?.message === "Rahul";

console.log(
  dynamicMappingPassed
    ? "PASS - Dynamic data mapping"
    : "FAIL - Dynamic data mapping"
);

// ==========================================
// TEST 2: FALSE BRANCH
// ==========================================

const falseResult = await executeWorkflow(workflow, {
  customerName: "Amit",
  orderAmount: 2000
});

console.log("\n===== FALSE BRANCH TEST =====");
console.log("Status:", falseResult.status);

console.log(
  "Executed nodes:",
  falseResult.executionLogs.map(log => log.nodeId)
);

const truePassed =
  trueResult.status === "COMPLETED" &&
  trueResult.executionLogs.length === 3 &&
  trueResult.executionLogs.some(log => log.nodeId === "action-vip") &&
  !trueResult.executionLogs.some(log => log.nodeId === "action-regular");

const falsePassed =
  falseResult.status === "COMPLETED" &&
  falseResult.executionLogs.length === 3 &&
  falseResult.executionLogs.some(log => log.nodeId === "action-regular") &&
  !falseResult.executionLogs.some(log => log.nodeId === "action-vip");

console.log("\n===== BRANCH RESULTS =====");
console.log(truePassed ? "PASS - TRUE branch" : "FAIL - TRUE branch");
console.log(falsePassed ? "PASS - FALSE branch" : "FAIL - FALSE branch");

// ==========================================
// TEST 3: UNKNOWN NODE TYPE
// ==========================================

console.log("\n===== UNKNOWN NODE TEST =====");

const invalidWorkflow = {
  ...workflow,
  nodes: workflow.nodes.map(node =>
    node.id === "action-vip"
      ? { ...node, type: "action.unknown" }
      : node
  )
};

const errorResult = await executeWorkflow(invalidWorkflow, {
  customerName: "Rahul",
  orderAmount: 6500
});

console.log("Status:", errorResult.status);
console.log("Error:", errorResult.error);

const unknownNodeLog = errorResult.executionLogs.find(
  log => log.nodeId === "action-vip"
);

const unknownNodePassed =
  errorResult.status === "FAILED" &&
  errorResult.error.includes("Node type not registered") &&
  unknownNodeLog?.status === "FAILED";

console.log(
  unknownNodePassed
    ? "PASS - Unknown node error handling"
    : "FAIL - Unknown node error handling"
);

// ==========================================
// TEST 4: INVALID NODE CONFIGURATION
// ==========================================

console.log("\n===== INVALID CONFIG TEST =====");

const invalidConfigWorkflow = {
  ...workflow,
  nodes: workflow.nodes.map(node =>
    node.id === "action-vip"
      ? {
          ...node,
          config: {
            message: 123
          }
        }
      : node
  )
};

const configResult = await executeWorkflow(
  invalidConfigWorkflow,
  {
    customerName: "Rahul",
    orderAmount: 6500
  }
);

console.log("Status:", configResult.status);
console.log("Error:", configResult.error);

const invalidConfigPassed =
  configResult.status === "FAILED" &&
  configResult.error.includes("Invalid config");

console.log(
  invalidConfigPassed
    ? "PASS - Invalid config handling"
    : "FAIL - Invalid config handling"
);

// ==========================================
// TEST 5: FAILED NODE LOGGING
// ==========================================

console.log("\n===== FAILED NODE LOGGING TEST =====");

const failedNodeLog = configResult.executionLogs.find(
  log => log.nodeId === "action-vip"
);

console.log("Failed node log:", failedNodeLog);

const failedNodeLoggingPassed =
  configResult.status === "FAILED" &&
  failedNodeLog?.status === "FAILED" &&
  failedNodeLog.nodeType === "action.log" &&
  failedNodeLog.error.includes("Invalid config");

console.log(
  failedNodeLoggingPassed
    ? "PASS - Failed node logging"
    : "FAIL - Failed node logging"
);

// ==========================================
// TEST 6: MISSING DATA MAPPING
// ==========================================

console.log("\n===== MISSING DATA TEST =====");

const missingDataWorkflow = {
  ...workflow,
  nodes: workflow.nodes.map(node =>
    node.id === "action-vip"
      ? {
          ...node,
          config: {
            message: "{{trigger.unknownField}}"
          }
        }
      : node
  )
};

const missingDataResult = await executeWorkflow(
  missingDataWorkflow,
  {
    customerName: "Rahul",
    orderAmount: 6500
  }
);

console.log("Status:", missingDataResult.status);
console.log("Error:", missingDataResult.error);

const missingDataFailedNode = missingDataResult.executionLogs.find(
  log => log.nodeId === "action-vip"
);

const missingDataPassed =
  missingDataResult.status === "FAILED" &&
  missingDataFailedNode?.status === "FAILED" &&
  missingDataFailedNode.error.includes("Data not found");

console.log(
  missingDataPassed
    ? "PASS - Missing data handling"
    : "FAIL - Missing data handling"
);

// ==========================================
// TEST 7: CYCLE DETECTION
// ==========================================

console.log("\n===== CYCLE DETECTION TEST =====");

const cyclicWorkflow = {
  ...workflow,
  edges: [
    ...workflow.edges,
    {
      id: "edge-cycle",
      source: "action-vip",
      target: "trigger-1"
    }
  ]
};

const cycleResult = await executeWorkflow(
  cyclicWorkflow,
  {
    customerName: "Rahul",
    orderAmount: 6500
  }
);

console.log("Status:", cycleResult.status);
console.log("Error:", cycleResult.error);

const cyclePassed =
  cycleResult.status === "FAILED" &&
  cycleResult.error.toLowerCase().includes("cycle");

console.log(
  cyclePassed
    ? "PASS - Cycle detection"
    : "FAIL - Cycle detection"
);

// ==========================================
// FINAL TEST SUMMARY
// ==========================================

const tests = [
  ["Dynamic data mapping", dynamicMappingPassed],
  ["TRUE branch", truePassed],
  ["FALSE branch", falsePassed],
  ["Unknown node handling", unknownNodePassed],
  ["Invalid config handling", invalidConfigPassed],
  ["Failed node logging", failedNodeLoggingPassed],
  ["Missing data handling", missingDataPassed],
  ["Cycle detection", cyclePassed]
];

const passedCount = tests.filter(([, passed]) => passed).length;

console.log("\n========== FINAL TEST SUMMARY ==========");

for (const [name, passed] of tests) {
  console.log(`${passed ? "PASS" : "FAIL"} - ${name}`);
}

console.log(`\nResult: ${passedCount}/${tests.length} tests passed`);

if (passedCount === tests.length) {
  console.log("ALL WORKFLOW EXECUTOR TESTS PASSED");
} else {
  console.log("SOME TESTS FAILED - CHECK THE OUTPUT ABOVE");
  process.exitCode = 1;
}
