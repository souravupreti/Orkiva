import "../config/env.js";
import { prisma } from "@orkiva/database";
import { workflowSchema } from "@orkiva/shared-contracts";
import { logger } from "../config/logger.js";
import { workflowQueue } from "../queue/workflow-queue.js";
import { addWorkflowJob } from "../queue/workflow-producer.js";
import {
  validateScheduleConfig,
  getNextRunAt
} from "./cron-validator.js";

export const SCHEDULE_JOB_NAME = "scheduled-workflow-tick";

export const getSchedulerId = (workflowId) => `schedule:${workflowId}`;

export const extractScheduleTrigger = (definition) => {
  if (!definition || !Array.isArray(definition.nodes)) {
    return null;
  }

  const triggerNode = definition.nodes.find(
    (node) => node.id === definition.triggerNodeId
  );

  if (!triggerNode || triggerNode.type !== "trigger.schedule") {
    return null;
  }

  return {
    cron: triggerNode.config?.cron,
    timezone: triggerNode.config?.timezone || "UTC",
    input:
      triggerNode.config?.input &&
      typeof triggerNode.config.input === "object" &&
      !Array.isArray(triggerNode.config.input)
        ? triggerNode.config.input
        : {}
  };
};

export const removeWorkflowSchedule = async (workflowId) => {
  const id = getSchedulerId(workflowId);
  try {
    await workflowQueue.removeJobScheduler(id);
  } catch (err) {
    logger.warn({ workflowId, schedulerId: id, err }, "Failed to remove BullMQ job scheduler");
  }
};

export const syncWorkflowSchedule = async (workflow) => {
  const schedulerId = getSchedulerId(workflow.id);
  const trigger = extractScheduleTrigger(workflow.definition);

  if (workflow.isActive && trigger) {
    const validated = validateScheduleConfig({
      cron: trigger.cron,
      timezone: trigger.timezone
    });

    await workflowQueue.upsertJobScheduler(
      schedulerId,
      {
        pattern: validated.cron,
        tz: validated.timezone
      },
      {
        name: SCHEDULE_JOB_NAME,
        data: {
          workflowId: workflow.id,
          organizationId: workflow.organizationId
        }
      }
    );

    return await prisma.workflowSchedule.upsert({
      where: { workflowId: workflow.id },
      create: {
        workflowId: workflow.id,
        organizationId: workflow.organizationId,
        cron: validated.cron,
        timezone: validated.timezone,
        isEnabled: true,
        bullmqJobKey: schedulerId,
        nextRunAt: validated.nextRunAt
      },
      update: {
        cron: validated.cron,
        timezone: validated.timezone,
        isEnabled: true,
        bullmqJobKey: schedulerId,
        nextRunAt: validated.nextRunAt
      }
    });
  }

  // Inactive or trigger changed away from schedule -> disable & remove
  await removeWorkflowSchedule(workflow.id);

  const existing = await prisma.workflowSchedule.findUnique({
    where: { workflowId: workflow.id },
    select: { id: true }
  });

  if (existing) {
    return await prisma.workflowSchedule.update({
      where: { workflowId: workflow.id },
      data: {
        isEnabled: false,
        bullmqJobKey: null,
        nextRunAt: null
      }
    });
  }

  return null;
};

export const getWorkflowSchedule = async ({ workflowId, organizationId }) => {
  const workflow = await prisma.workflow.findFirst({
    where: { id: workflowId, organizationId },
    select: { id: true }
  });

  if (!workflow) {
    return { outcome: "not_found" };
  }

  const schedule = await prisma.workflowSchedule.findUnique({
    where: { workflowId }
  });

  return { outcome: "found", schedule };
};

export const handleScheduledTick = async ({ workflowId, organizationId }) => {
  const workflow = await prisma.workflow.findFirst({
    where: { id: workflowId, organizationId },
    include: { schedule: true }
  });

  if (!workflow || !workflow.isActive || !workflow.schedule?.isEnabled) {
    logger.info(
      { workflowId, organizationId },
      "Skipping scheduled tick: workflow inactive or schedule disabled"
    );
    return { skipped: true, reason: "inactive_or_disabled" };
  }

  const defResult = workflowSchema.safeParse(workflow.definition);
  if (!defResult.success) {
    logger.error({ workflowId }, "Skipping scheduled tick: invalid workflow definition");
    return { skipped: true, reason: "invalid_definition" };
  }

  const trigger = extractScheduleTrigger(defResult.data);
  if (!trigger) {
    await syncWorkflowSchedule(workflow);
    return { skipped: true, reason: "trigger_changed" };
  }

  // Overlap guard: skip if a previous execution is still PENDING or RUNNING
  const activeExecution = await prisma.workflowExecution.findFirst({
    where: {
      workflowId: workflow.id,
      status: { in: ["PENDING", "RUNNING"] }
    },
    select: { id: true, status: true }
  });

  if (activeExecution) {
    logger.info(
      { workflowId: workflow.id, activeExecutionId: activeExecution.id },
      "Skipping scheduled tick: previous execution still in progress"
    );
    return { skipped: true, reason: "previous_execution_in_progress" };
  }

  const now = new Date();
  const triggerInput = {
    ...trigger.input,
    triggerType: "SCHEDULE",
    scheduledAt: now.toISOString()
  };

  const queued = await addWorkflowJob(defResult.data, triggerInput, {
    workflowId: workflow.id,
    organizationId: workflow.organizationId,
    triggeredById: workflow.createdById
  });

  let nextRunAt = null;
  try {
    nextRunAt = getNextRunAt(workflow.schedule.cron, workflow.schedule.timezone);
  } catch {
    nextRunAt = null;
  }

  await prisma.workflowSchedule.update({
    where: { workflowId: workflow.id },
    data: {
      lastTriggeredAt: now,
      nextRunAt
    }
  });

  logger.info(
    { workflowId: workflow.id, executionId: queued.executionId },
    "Scheduled workflow execution queued"
  );

  return {
    skipped: false,
    executionId: queued.executionId
  };
};
