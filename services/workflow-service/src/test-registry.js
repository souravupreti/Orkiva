
import {
  getNode,
  hasNode,
  getAllNodes,
  registerNode
} from "./registry/node-registry.js";

import "./registry/register-builtins.js";

let failedCount = 0;

function check(label, condition) {
  console.log(`${condition ? "PASS" : "FAIL"} - ${label}`);
  if (!condition) failedCount++;
}

console.log("\n===== NODE REGISTRY TESTS =====\n");

// Test 1: Check registered node
check("Manual trigger registered", hasNode("trigger.manual"));

// Test 2: Get node details
const logNode = getNode("action.log");
check("Log action retrieved", Boolean(logNode));

// Test 3: Validate node configuration
const validConfig = logNode.configSchema.safeParse({
  message: "Hello from Orkiva"
});
check("Valid configuration", validConfig.success);

// Test 4: Reject invalid configuration
const invalidConfig = logNode.configSchema.safeParse({
  message: ""
});
check("Invalid configuration rejected", !invalidConfig.success);

// Test 5: Execute registered node
const executionResult = await logNode.execute({
  message: "Hello from Orkiva"
});
check("Node execution successful", executionResult.success);

// Test 6: Get all registered nodes
const nodes = getAllNodes();
check("Node catalogue retrieved", nodes.length === 11);
check("Webhook trigger registered", hasNode("trigger.webhook"));
check("Schedule trigger registered", hasNode("trigger.schedule"));
check("HTTP Request action registered", hasNode("action.http_request"));
check("Send Email action registered", hasNode("action.send_email"));
check("LLM action registered", hasNode("action.llm"));
check("Connector action registered", hasNode("action.connector"));
check("Loop logic node registered", hasNode("logic.loop"));
check("Merge logic node registered", hasNode("logic.merge"));

// Test 7: Reject duplicate registration
let duplicateRejected = false;
try {
  registerNode(logNode);
} catch {
  duplicateRejected = true;
}
check("Duplicate registration rejected", duplicateRejected);

console.log("\nRegistered nodes:");
console.log(nodes);

console.log("\n===== TESTING COMPLETED =====");

if (failedCount > 0) {
  process.exitCode = 1;
}
