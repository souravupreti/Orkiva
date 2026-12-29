
import { prisma } from "@orkiva/database";

import {
  createExecution,
  startExecution,
  completeExecution,
  failExecution
} from "./execution/execution-service.js";

const testIds = {
  workflowId: "11111111-1111-4111-8111-111111111111",
  organizationId: "22222222-2222-4222-8222-222222222222",
  triggeredById: "33333333-3333-4333-8333-333333333333"
};

try {
  await prisma.$connect();

  console.log("\n===== TEST 1: CREATE EXECUTION =====");

  const execution = await createExecution({
    ...testIds,
    input: {
      customerName: "Rahul",
      orderAmount: 6500
    }
  });

  console.log("Created:", execution.id);
  console.log("Status:", execution.status);

  console.log("\n===== TEST 2: START EXECUTION =====");

  const running = await startExecution(execution.id);

  console.log("Status:", running.status);
  console.log("Started At:", running.startedAt);

  console.log("\n===== TEST 3: COMPLETE EXECUTION =====");

  const completed = await completeExecution(execution.id, {
    message: "Workflow completed successfully",
    result: "VIP customer"
  });

  console.log("Status:", completed.status);
  console.log("Output:", completed.output);
  console.log("Completed At:", completed.completedAt);

  console.log("\n===== TEST 4: FAILED EXECUTION =====");

  const failedExecution = await createExecution({
    ...testIds,
    input: { customerName: "Amit" }
  });

  await startExecution(failedExecution.id);

  const failed = await failExecution(
    failedExecution.id,
    new Error("Test workflow failure")
  );

  console.log("Status:", failed.status);
  console.log("Error:", failed.error);

  console.log("\nALL EXECUTION PERSISTENCE TESTS PASSED!");

} catch (error) {
  console.error("TEST FAILED:", error);
} finally {
  await prisma.$disconnect();
}
