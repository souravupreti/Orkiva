
import { resolveData } from "./engine/data-mapper.js";

// Previous node outputs
const executionContext = {
  trigger_1: {
    customer: {
      name: "Rahul",
      email: "rahul@gmail.com"
    },
    order: {
      total: 1500
    }
  },

  action_1: {
    success: true,
    messageId: "msg_123"
  }
};

let failedCount = 0;

// Helper function
function runTest(name, callback, expected) {
  try {
    const result = callback();

    if (expected === "ERROR") {
      failedCount++;
      console.log(`FAIL - ${name}: Expected an error`);
      return;
    }

    const passed =
      JSON.stringify(result) === JSON.stringify(expected);

    if (!passed) {
      failedCount++;
    }

    console.log(`${passed ? "PASS" : "FAIL"} - ${name}`);

    if (!passed) {
      console.log("Expected:", expected);
      console.log("Received:", result);
    }
  } catch (error) {
    if (expected === "ERROR") {
      console.log(`PASS - ${name}`);
    } else {
      failedCount++;
      console.log(`FAIL - ${name}: ${error.message}`);
    }
  }
}

console.log("\n===== DATA MAPPER TESTS =====\n");

// Test 1: Simple property
runTest(
  "Resolve customer name",
  () => resolveData(
    "{{trigger_1.customer.name}}",
    executionContext
  ),
  "Rahul"
);

// Test 2: Nested property
runTest(
  "Resolve customer email",
  () => resolveData(
    "{{trigger_1.customer.email}}",
    executionContext
  ),
  "rahul@gmail.com"
);

// Test 3: Preserve number type
runTest(
  "Resolve numeric value",
  () => resolveData(
    "{{trigger_1.order.total}}",
    executionContext
  ),
  1500
);

// Test 4: Resolve an object
runTest(
  "Resolve multiple object properties",
  () => resolveData({
    to: "{{trigger_1.customer.email}}",
    name: "{{trigger_1.customer.name}}",
    message: "Welcome to Orkiva"
  }, executionContext),
  {
    to: "rahul@gmail.com",
    name: "Rahul",
    message: "Welcome to Orkiva"
  }
);

// Test 5: Resolve an array
runTest(
  "Resolve array values",
  () => resolveData([
    "{{trigger_1.customer.name}}",
    "{{trigger_1.order.total}}"
  ], executionContext),
  ["Rahul", 1500]
);

// Test 6: Preserve normal values
runTest(
  "Preserve static values",
  () => resolveData({
    active: true,
    count: 10,
    message: "Hello"
  }, executionContext),
  {
    active: true,
    count: 10,
    message: "Hello"
  }
);

// Test 7: Missing property
runTest(
  "Reject missing property",
  () => resolveData(
    "{{trigger_1.customer.phone}}",
    executionContext
  ),
  "ERROR"
);

// Test 8: Reject unsafe property traversal
runTest(
  "Reject unsafe property path",
  () => resolveData(
    "{{trigger_1.constructor}}",
    executionContext
  ),
  "ERROR"
);

// Test 9: Reject unsafe object key (__proto__ / constructor)
runTest(
  "Reject unsafe object key",
  () => resolveData(
    JSON.parse('{"__proto__":{"polluted":true}}'),
    executionContext
  ),
  "ERROR"
);

// Test 10: Reject invalid/empty path
runTest(
  "Reject empty path expression",
  () => resolveData("{{   }}", executionContext),
  "ERROR"
);

console.log("\n===== TESTING COMPLETED =====");

if (failedCount > 0) {
  process.exitCode = 1;
}
