import "../config/env.js";
import { prisma } from "@orkiva/database";
import { aggregateExecutionTelemetry } from "../engine/telemetry.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isValidExecutionId = (executionId) => {
  return typeof executionId === "string" && UUID_PATTERN.test(executionId);
};

const assertExecutionId = (executionId) => {
  if (!isValidExecutionId(executionId)) {
    throw new Error(`Invalid execution ID: ${executionId}`);
  }
};

// 1. Create a new execution record
export const createExecution = async ({
  workflowId,
  organizationId,
  triggeredById,
  input = {}
}) => {
  if (!isValidExecutionId(workflowId)) {
    throw new Error(`Invalid workflow ID: ${workflowId}`);
  }
  if (!isValidExecutionId(organizationId)) {
    throw new Error(`Invalid organization ID: ${organizationId}`);
  }
  if (!isValidExecutionId(triggeredById)) {
    throw new Error(`Invalid triggeredBy ID: ${triggeredById}`);
  }

  const workflow = await prisma.workflow.findUnique({
    where: { id: workflowId },
    select: { id: true, organizationId: true }
  });

  if (!workflow) {
    throw new Error(`Workflow not found: ${workflowId}`);
  }

  if (workflow.organizationId !== organizationId) {
    throw new Error("Workflow does not belong to the specified organization");
  }

  return await prisma.workflowExecution.create({
    data: {
      workflowId,
      organizationId,
      triggeredById,
      input,
      status: "PENDING"
    }
  });
};

// 2. Mark execution as running (preserve startedAt across retries; never override CANCELLED)
export const startExecution = async (executionId) => {
  assertExecutionId(executionId);

  await prisma.workflowExecution.updateMany({
    where: {
      id: executionId,
      status: "PENDING"
    },
    data: {
      status: "RUNNING",
      startedAt: new Date()
    }
  });

  const execution = await prisma.workflowExecution.findUnique({
    where: { id: executionId }
  });

  if (!execution) {
    throw new Error(`Execution not found: ${executionId}`);
  }

  return execution;
};

// 3. Mark execution as completed (never override CANCELLED)
export const completeExecution = async (executionId, output) => {
  assertExecutionId(executionId);

  await prisma.workflowExecution.updateMany({
    where: {
      id: executionId,
      status: { not: "CANCELLED" }
    },
    data: {
      status: "COMPLETED",
      output,
      error: null,
      completedAt: new Date()
    }
  });

  return await prisma.workflowExecution.findUnique({
    where: { id: executionId }
  });
};

// 4. Mark execution as failed (never override CANCELLED)
export const failExecution = async (executionId, error) => {
  assertExecutionId(executionId);

  const errorMessage =
    error?.message ||
    (error != null ? String(error) : "Unknown execution error");

  await prisma.workflowExecution.updateMany({
    where: {
      id: executionId,
      status: { not: "CANCELLED" }
    },
    data: {
      status: "FAILED",
      error: errorMessage,
      completedAt: new Date()
    }
  });

  return await prisma.workflowExecution.findUnique({
    where: { id: executionId }
  });
};

// 5. List executions for an organization (paginated)
export const listExecutions = async ({
  organizationId,
  workflowId,
  status,
  page = 1,
  limit = 20
}) => {
  const where = { organizationId };

  if (workflowId) {
    where.workflowId = workflowId;
  }

  if (status) {
    where.status = status;
  }

  const skip = (page - 1) * limit;

  const [data, total] = await prisma.$transaction([
    prisma.workflowExecution.findMany({
      where,
      select: {
        id: true,
        workflowId: true,
        organizationId: true,
        triggeredById: true,
        status: true,
        output: true,
        error: true,
        startedAt: true,
        completedAt: true,
        createdAt: true,
        updatedAt: true
      },
      orderBy: { createdAt: "desc" },
      skip,
      take: limit
    }),
    prisma.workflowExecution.count({ where })
  ]);

  const summaries = data.map(({ output, ...row }) => ({
    ...row,
    telemetry: aggregateExecutionTelemetry(output?.executionLogs)
  }));

  return {
    data: summaries,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit)
    }
  };
};

// 6. Get execution details scoped to organization
export const getExecutionById = async ({ id, organizationId }) => {
  const execution = await prisma.workflowExecution.findFirst({
    where: {
      id,
      organizationId
    },
    select: {
      id: true,
      workflowId: true,
      organizationId: true,
      triggeredById: true,
      status: true,
      input: true,
      output: true,
      error: true,
      startedAt: true,
      completedAt: true,
      createdAt: true,
      updatedAt: true
    }
  });

  if (!execution) {
    return null;
  }

  return {
    ...execution,
    telemetry: aggregateExecutionTelemetry(execution.output?.executionLogs)
  };
};

// 7. Cancel a PENDING or RUNNING execution atomically
export const cancelExecution = async ({ id, organizationId }) => {
  assertExecutionId(id);

  const updated = await prisma.workflowExecution.updateMany({
    where: {
      id,
      organizationId,
      status: { in: ["PENDING", "RUNNING"] }
    },
    data: {
      status: "CANCELLED",
      completedAt: new Date()
    }
  });

  if (updated.count === 1) {
    const execution = await getExecutionById({ id, organizationId });
    return { outcome: "cancelled", execution };
  }

  const existing = await prisma.workflowExecution.findFirst({
    where: { id, organizationId },
    select: { id: true, status: true }
  });

  if (!existing) {
    return { outcome: "not_found" };
  }

  return { outcome: "conflict", status: existing.status };
};

export const isExecutionCancelled = async (executionId) => {
  const row = await prisma.workflowExecution.findUnique({
    where: { id: executionId },
    select: { status: true }
  });
  return row?.status === "CANCELLED";
};

// 8. Step-level persistence helpers
export const recordStepStart = async ({
  executionId,
  nodeId,
  nodeType,
  attempt,
  input
}) => {
  return await prisma.workflowExecutionStep.create({
    data: {
      executionId,
      nodeId,
      nodeType,
      status: "RUNNING",
      attempt,
      input,
      startedAt: new Date()
    },
    select: { id: true }
  });
};

export const recordStepComplete = async (stepId, { output, durationMs }) => {
  return await prisma.workflowExecutionStep.update({
    where: { id: stepId },
    data: {
      status: "COMPLETED",
      output,
      durationMs,
      finishedAt: new Date()
    }
  });
};

export const recordStepFail = async (stepId, { error, durationMs }) => {
  return await prisma.workflowExecutionStep.update({
    where: { id: stepId },
    data: {
      status: "FAILED",
      error,
      durationMs,
      finishedAt: new Date()
    }
  });
};

export const listExecutionSteps = async ({ executionId, organizationId }) => {
  const execution = await prisma.workflowExecution.findFirst({
    where: { id: executionId, organizationId },
    select: { id: true }
  });

  if (!execution) {
    return null;
  }

  return await prisma.workflowExecutionStep.findMany({
    where: { executionId },
    select: {
      id: true,
      nodeId: true,
      nodeType: true,
      status: true,
      attempt: true,
      input: true,
      output: true,
      error: true,
      startedAt: true,
      finishedAt: true,
      durationMs: true,
      createdAt: true
    },
    orderBy: [{ createdAt: "asc" }, { attempt: "asc" }]
  });
};
