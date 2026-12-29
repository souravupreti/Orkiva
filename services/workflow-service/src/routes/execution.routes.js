import express from "express";
import { z } from "zod";
import { workflowSchema, getExecutionOrder } from "@orkiva/shared-contracts";
import { authenticate } from "../middleware/auth.middleware.js";
import { authorizeOrganization } from "../middleware/authorize-organization.js";
import {
  listExecutions,
  getExecutionById,
  listExecutionSteps,
  cancelExecution
} from "../execution/execution-service.js";
import { getWorkflowById } from "../workflow/workflow-service.js";
import { addWorkflowJob } from "../queue/workflow-producer.js";
import { workflowQueue } from "../queue/workflow-queue.js";

const router = express.Router();

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const listExecutionsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  workflowId: z
    .string()
    .regex(UUID_PATTERN, "Invalid workflow ID format")
    .optional(),
  status: z
    .enum(["PENDING", "RUNNING", "COMPLETED", "FAILED", "CANCELLED"])
    .optional()
});

const validateUuidParam = (req, res, next) => {
  if (!UUID_PATTERN.test(req.params.id)) {
    return res.status(400).json({
      success: false,
      message: "Invalid execution ID format"
    });
  }
  next();
};

// GET /executions
router.get(
  "/",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER", "VIEWER"),
  async (req, res, next) => {
    try {
      const result = listExecutionsQuerySchema.safeParse(req.query);

      if (!result.success) {
        return res.status(400).json({
          success: false,
          message: "Invalid query parameters",
          errors: result.error.issues.map((issue) => ({
            field: issue.path.join("."),
            message: issue.message
          }))
        });
      }

      const list = await listExecutions({
        organizationId: req.organizationId,
        ...result.data
      });

      return res.status(200).json({
        success: true,
        ...list
      });
    } catch (error) {
      next(error);
    }
  }
);

// GET /executions/:id
router.get(
  "/:id",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER", "VIEWER"),
  validateUuidParam,
  async (req, res, next) => {
    try {
      const execution = await getExecutionById({
        id: req.params.id,
        organizationId: req.organizationId
      });

      if (!execution) {
        return res.status(404).json({
          success: false,
          message: "Execution not found"
        });
      }

      return res.status(200).json({
        success: true,
        data: execution
      });
    } catch (error) {
      next(error);
    }
  }
);

// GET /executions/:id/steps (all 4 roles, org-scoped)
router.get(
  "/:id/steps",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER", "VIEWER"),
  validateUuidParam,
  async (req, res, next) => {
    try {
      const steps = await listExecutionSteps({
        executionId: req.params.id,
        organizationId: req.organizationId
      });

      if (!steps) {
        return res.status(404).json({
          success: false,
          message: "Execution not found"
        });
      }

      return res.status(200).json({
        success: true,
        count: steps.length,
        data: steps
      });
    } catch (error) {
      next(error);
    }
  }
);

// POST /executions/:id/cancel (OWNER, ADMIN, MEMBER, org-scoped)
router.post(
  "/:id/cancel",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER"),
  validateUuidParam,
  async (req, res, next) => {
    try {
      const result = await cancelExecution({
        id: req.params.id,
        organizationId: req.organizationId
      });

      if (result.outcome === "not_found") {
        return res.status(404).json({
          success: false,
          message: "Execution not found"
        });
      }

      if (result.outcome === "conflict") {
        return res.status(409).json({
          success: false,
          message: `Cannot cancel execution with status ${result.status}`
        });
      }

      // Best-effort removal from BullMQ if still waiting/delayed
      try {
        const job = await workflowQueue.getJob(req.params.id);
        if (job) {
          const state = await job.getState();
          if (state === "waiting" || state === "delayed") {
            await job.remove();
          }
        }
      } catch {
        // Active jobs will observe CANCELLED via isCancelled() between steps
      }

      return res.status(200).json({
        success: true,
        message: "Execution cancelled successfully",
        data: result.execution
      });
    } catch (error) {
      next(error);
    }
  }
);

// POST /executions/:id/replay (OWNER, ADMIN, MEMBER, org-scoped)
router.post(
  "/:id/replay",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER"),
  validateUuidParam,
  async (req, res, next) => {
    try {
      const original = await getExecutionById({
        id: req.params.id,
        organizationId: req.organizationId
      });

      if (!original) {
        return res.status(404).json({
          success: false,
          message: "Execution not found"
        });
      }

      const workflow = await getWorkflowById({
        id: original.workflowId,
        organizationId: req.organizationId
      });

      if (!workflow) {
        return res.status(404).json({
          success: false,
          message: "Workflow not found"
        });
      }

      if (!workflow.isActive) {
        return res.status(409).json({
          success: false,
          message: "Workflow is inactive and cannot be replayed"
        });
      }

      const definitionResult = workflowSchema.safeParse(workflow.definition);
      if (!definitionResult.success) {
        return res.status(400).json({
          success: false,
          message: "Stored workflow definition is invalid"
        });
      }

      try {
        getExecutionOrder(definitionResult.data);
      } catch (error) {
        return res.status(400).json({
          success: false,
          message: error.message
        });
      }

      const replayInput =
        original.input &&
        typeof original.input === "object" &&
        !Array.isArray(original.input)
          ? original.input
          : {};

      const queued = await addWorkflowJob(definitionResult.data, replayInput, {
        workflowId: workflow.id,
        organizationId: req.organizationId,
        triggeredById: req.user.id
      });

      return res.status(202).json({
        success: true,
        message: "Execution replayed and queued",
        data: {
          executionId: queued.executionId,
          replayedFromExecutionId: original.id,
          jobId: queued.jobId,
          status: "PENDING"
        }
      });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
