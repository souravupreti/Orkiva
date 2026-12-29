import express from "express";
import { z } from "zod";
import { workflowSchema, getExecutionOrder } from "@orkiva/shared-contracts";
import { authenticate } from "../middleware/auth.middleware.js";
import { authorizeOrganization } from "../middleware/authorize-organization.js";
import {
  createWorkflow,
  listWorkflows,
  getWorkflowById,
  updateWorkflow,
  deleteWorkflow,
  listWorkflowVersions,
  rollbackWorkflowVersion,
  redactWorkflow
} from "../workflow/workflow-service.js";
import { addWorkflowJob } from "../queue/workflow-producer.js";
import {
  extractScheduleTrigger,
  syncWorkflowSchedule,
  removeWorkflowSchedule,
  getWorkflowSchedule
} from "../schedule/schedule-service.js";
import { validateScheduleConfig } from "../schedule/cron-validator.js";
import {
  generateWorkflowDraft,
  editWorkflowWithAi,
  WorkflowGenerationError
} from "../workflow/workflow-generator.js";

const router = express.Router();

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const createWorkflowSchema = z.object({
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(500).optional(),
  definition: workflowSchema,
  isActive: z.boolean().optional()
});

const updateWorkflowSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    definition: workflowSchema.optional(),
    isActive: z.boolean().optional()
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field is required to update"
  });

const executeWorkflowSchema = z.object({
  input: z.record(z.string(), z.unknown()).default({})
});

const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20)
});

const validateUuidParam = (req, res, next) => {
  if (!UUID_PATTERN.test(req.params.id)) {
    return res.status(400).json({
      success: false,
      message: "Invalid workflow ID format"
    });
  }
  next();
};

const validateDag = (definition) => {
  try {
    getExecutionOrder(definition);
    return null;
  } catch (error) {
    return error.message;
  }
};

const validateDefinitionSchedule = (definition) => {
  const trigger = extractScheduleTrigger(definition);
  if (!trigger) {
    return null;
  }

  try {
    validateScheduleConfig({
      cron: trigger.cron,
      timezone: trigger.timezone
    });
    return null;
  } catch (error) {
    return error.message;
  }
};

const formatZodErrors = (error) =>
  error.issues.map((issue) => ({
    field: issue.path.join("."),
    message: issue.message
  }));

// POST /workflows
router.post(
  "/",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER"),
  async (req, res, next) => {
    try {
      const result = createWorkflowSchema.safeParse(req.body);

      if (!result.success) {
        return res.status(400).json({
          success: false,
          message: "Invalid workflow data",
          errors: formatZodErrors(result.error)
        });
      }

      const dagError = validateDag(result.data.definition);
      if (dagError) {
        return res.status(400).json({
          success: false,
          message: dagError
        });
      }

      const scheduleError = validateDefinitionSchedule(result.data.definition);
      if (scheduleError) {
        return res.status(400).json({
          success: false,
          message: scheduleError
        });
      }

      const workflow = await createWorkflow({
        ...result.data,
        organizationId: req.organizationId,
        createdById: req.user.id
      });

      await syncWorkflowSchedule(workflow);

      return res.status(201).json({
        success: true,
        message: "Workflow created successfully",
        data: redactWorkflow(workflow)
      });
    } catch (error) {
      next(error);
    }
  }
);

// GET /workflows
router.get(
  "/",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER", "VIEWER"),
  async (req, res, next) => {
    try {
      const result = paginationSchema.safeParse(req.query);

      if (!result.success) {
        return res.status(400).json({
          success: false,
          message: "Invalid pagination parameters",
          errors: formatZodErrors(result.error)
        });
      }

      const list = await listWorkflows({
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

// POST /workflows/generate — return a validated draft (never auto-saves to DB)
router.post(
  "/generate",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER"),
  async (req, res, next) => {
    try {
      const draft = await generateWorkflowDraft(req.body ?? {}, {
        organizationId: req.organizationId
      });

      return res.status(200).json({
        success: true,
        message: "Workflow draft generated",
        data: draft
      });
    } catch (error) {
      if (error instanceof WorkflowGenerationError) {
        return res.status(error.statusCode).json({
          success: false,
          message: error.message,
          ...(error.errors ? { errors: error.errors } : {})
        });
      }
      next(error);
    }
  }
);

// GET /workflows/:id
router.get(
  "/:id",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER", "VIEWER"),
  validateUuidParam,
  async (req, res, next) => {
    try {
      const workflow = await getWorkflowById({
        id: req.params.id,
        organizationId: req.organizationId
      });

      if (!workflow) {
        return res.status(404).json({
          success: false,
          message: "Workflow not found"
        });
      }

      return res.status(200).json({
        success: true,
        data: redactWorkflow(workflow)
      });
    } catch (error) {
      next(error);
    }
  }
);

// PUT /workflows/:id
router.put(
  "/:id",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER"),
  validateUuidParam,
  async (req, res, next) => {
    try {
      const result = updateWorkflowSchema.safeParse(req.body);

      if (!result.success) {
        return res.status(400).json({
          success: false,
          message: "Invalid workflow update data",
          errors: formatZodErrors(result.error)
        });
      }

      if (result.data.definition) {
        const dagError = validateDag(result.data.definition);
        if (dagError) {
          return res.status(400).json({
            success: false,
            message: dagError
          });
        }

        const scheduleError = validateDefinitionSchedule(result.data.definition);
        if (scheduleError) {
          return res.status(400).json({
            success: false,
            message: scheduleError
          });
        }
      }

      const workflow = await updateWorkflow({
        id: req.params.id,
        organizationId: req.organizationId,
        data: result.data,
        updatedById: req.user.id
      });

      if (!workflow) {
        return res.status(404).json({
          success: false,
          message: "Workflow not found"
        });
      }

      await syncWorkflowSchedule(workflow);

      return res.status(200).json({
        success: true,
        message: "Workflow updated successfully",
        data: redactWorkflow(workflow)
      });
    } catch (error) {
      next(error);
    }
  }
);

// DELETE /workflows/:id
router.delete(
  "/:id",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN"),
  validateUuidParam,
  async (req, res, next) => {
    try {
      const deleted = await deleteWorkflow({
        id: req.params.id,
        organizationId: req.organizationId
      });

      if (!deleted) {
        return res.status(404).json({
          success: false,
          message: "Workflow not found"
        });
      }

      await removeWorkflowSchedule(req.params.id);

      return res.status(200).json({
        success: true,
        message: "Workflow deleted successfully",
        data: deleted
      });
    } catch (error) {
      if (error.code === "P2003") {
        return res.status(409).json({
          success: false,
          message: "Cannot delete workflow with existing executions"
        });
      }

      next(error);
    }
  }
);

// POST /workflows/:id/execute
router.post(
  "/:id/execute",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER"),
  validateUuidParam,
  async (req, res, next) => {
    try {
      const bodyResult = executeWorkflowSchema.safeParse(req.body ?? {});

      if (!bodyResult.success) {
        return res.status(400).json({
          success: false,
          message: "Invalid execution input",
          errors: formatZodErrors(bodyResult.error)
        });
      }

      const workflow = await getWorkflowById({
        id: req.params.id,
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
          message: "Workflow is inactive and cannot be executed"
        });
      }

      const definitionResult = workflowSchema.safeParse(workflow.definition);

      if (!definitionResult.success) {
        return res.status(400).json({
          success: false,
          message: "Stored workflow definition is invalid",
          errors: formatZodErrors(definitionResult.error)
        });
      }

      const dagError = validateDag(definitionResult.data);
      if (dagError) {
        return res.status(400).json({
          success: false,
          message: dagError
        });
      }

      const queued = await addWorkflowJob(
        definitionResult.data,
        bodyResult.data.input,
        {
          workflowId: workflow.id,
          organizationId: workflow.organizationId,
          triggeredById: req.user.id
        }
      );

      return res.status(202).json({
        success: true,
        message: "Workflow queued for execution",
        data: {
          executionId: queued.executionId,
          jobId: queued.jobId,
          status: "PENDING"
        }
      });
    } catch (error) {
      next(error);
    }
  }
);

// POST /workflows/:id/ai-edit — return a validated edited preview (never auto-saves)
router.post(
  "/:id/ai-edit",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER"),
  validateUuidParam,
  async (req, res, next) => {
    try {
      const workflow = await getWorkflowById({
        id: req.params.id,
        organizationId: req.organizationId
      });

      if (!workflow) {
        return res.status(404).json({
          success: false,
          message: "Workflow not found"
        });
      }

      const result = await editWorkflowWithAi(req.body ?? {}, {
        currentDefinition: workflow.definition,
        organizationId: req.organizationId
      });

      return res.status(200).json({
        success: true,
        message: "AI workflow edit preview ready",
        data: result
      });
    } catch (error) {
      if (error instanceof WorkflowGenerationError) {
        return res.status(error.statusCode).json({
          success: false,
          message: error.message,
          ...(error.errors ? { errors: error.errors } : {})
        });
      }
      next(error);
    }
  }
);

// GET /workflows/:id/versions (all 4 roles, org-scoped)
router.get(
  "/:id/versions",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER", "VIEWER"),
  validateUuidParam,
  async (req, res, next) => {
    try {
      const versions = await listWorkflowVersions({
        workflowId: req.params.id,
        organizationId: req.organizationId
      });

      if (!versions) {
        return res.status(404).json({
          success: false,
          message: "Workflow not found"
        });
      }

      return res.status(200).json({
        success: true,
        count: versions.length,
        data: versions
      });
    } catch (error) {
      next(error);
    }
  }
);

// POST /workflows/:id/versions/:versionId/rollback (OWNER, ADMIN, MEMBER, org-scoped)
router.post(
  "/:id/versions/:versionId/rollback",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER"),
  validateUuidParam,
  async (req, res, next) => {
    try {
      if (!UUID_PATTERN.test(req.params.versionId)) {
        return res.status(400).json({
          success: false,
          message: "Invalid version ID format"
        });
      }

      const result = await rollbackWorkflowVersion({
        workflowId: req.params.id,
        versionId: req.params.versionId,
        organizationId: req.organizationId,
        updatedById: req.user.id
      });

      if (!result) {
        return res.status(404).json({
          success: false,
          message: "Workflow or version not found"
        });
      }

      await syncWorkflowSchedule(result.workflow);

      return res.status(200).json({
        success: true,
        message: `Rolled back to v${result.restoredFromVersion} (saved as v${result.newVersion})`,
        data: {
          workflow: redactWorkflow(result.workflow),
          restoredFromVersion: result.restoredFromVersion,
          newVersion: result.newVersion
        }
      });
    } catch (error) {
      next(error);
    }
  }
);

// GET /workflows/:id/schedule (all 4 roles, org-scoped)
router.get(
  "/:id/schedule",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER", "VIEWER"),
  validateUuidParam,
  async (req, res, next) => {
    try {
      const result = await getWorkflowSchedule({
        workflowId: req.params.id,
        organizationId: req.organizationId
      });

      if (result.outcome === "not_found") {
        return res.status(404).json({
          success: false,
          message: "Workflow not found"
        });
      }

      return res.status(200).json({
        success: true,
        data: result.schedule
      });
    } catch (error) {
      next(error);
    }
  }
);

// POST /workflows/:id/schedule/sync (OWNER, ADMIN, MEMBER, org-scoped)
router.post(
  "/:id/schedule/sync",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER"),
  validateUuidParam,
  async (req, res, next) => {
    try {
      const workflow = await getWorkflowById({
        id: req.params.id,
        organizationId: req.organizationId
      });

      if (!workflow) {
        return res.status(404).json({
          success: false,
          message: "Workflow not found"
        });
      }

      const schedule = await syncWorkflowSchedule(workflow);

      return res.status(200).json({
        success: true,
        message: "Schedule synced successfully",
        data: schedule
      });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
