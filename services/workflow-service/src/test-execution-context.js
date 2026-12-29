
import {
  createExecutionContext,
  saveNodeOutput
} from "./engine/execution-context.js";

const input = {
  customerName: "Rahul",
  orderAmount: 6500
};

const context = createExecutionContext(input);

let failedCount = 0;

function check(label, condition) {
  console.log(`${condition ? "PASS" : "FAIL"} - ${label}`);
  if (!condition) failedCount++;
}

// Test initial context
check(
  "Execution context created",
  context.input.customerName === "Rahul" &&
  context.trigger.orderAmount === 6500
);

// Save node output
saveNodeOutput(context, "action-1", {
  success: true,
  message: "VIP customer"
});

// Test stored output
check("Node output stored", context["action-1"].message === "VIP customer");

// Test separate executions
const secondContext = createExecutionContext({
  customerName: "Amit"
});

check(
  "Execution contexts are independent",
  secondContext.trigger.customerName === "Amit" &&
  !secondContext["action-1"]
);

// Reject reserved / prototype-polluting node IDs
for (const reservedId of ["input", "trigger", "__proto__", "prototype", "constructor"]) {
  let rejected = false;
  try {
    saveNodeOutput(context, reservedId, { bad: true });
  } catch {
    rejected = true;
  }
  check(`Reject reserved node ID: ${reservedId}`, rejected);
}

console.log("\nExecution context testing completed");

if (failedCount > 0) {
  process.exitCode = 1;
}
