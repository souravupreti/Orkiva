import { prisma } from "@orkiva/database";

try {
  await prisma.$connect();

  console.log("Workflow Service connected to PostgreSQL!");

  const result = await prisma.workflowExecution.count();

  console.log("Total workflow executions:", result);
} catch (error) {
  console.error("Database test failed:", error.message);
} finally {
  await prisma.$disconnect();
}