import express from "express";
import {
  connectorBlueprintSchema,
  connectorBlueprintUpdateSchema
} from "@orkiva/shared-contracts";
import { authenticate } from "../middleware/auth.middleware.js";
import { authorizeOrganization } from "../middleware/authorize-organization.js";
import {
  listConnectors,
  createConnector,
  updateConnector,
  deleteConnector
} from "../connectors/connector-service.js";

const router = express.Router();

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const formatFriendlyErrors = (zodError) =>
  zodError.issues.map((issue) => ({
    field: issue.path.join(".") || "connector",
    message: issue.message
  }));

const validateUuidParam = (req, res, next) => {
  if (!UUID_PATTERN.test(req.params.id)) {
    return res.status(400).json({
      success: false,
      message: "Please provide a valid connector ID."
    });
  }
  next();
};

// All Admin Connector Registry routes require OWNER or ADMIN role
router.use(authenticate, authorizeOrganization("OWNER", "ADMIN"));

// GET /admin/connectors
router.get("/", async (req, res, next) => {
  try {
    const connectors = await listConnectors({ activeOnly: false });
    return res.status(200).json({
      success: true,
      count: connectors.length,
      data: connectors
    });
  } catch (error) {
    next(error);
  }
});

// POST /admin/connectors
router.post("/", async (req, res, next) => {
  try {
    const parsed = connectorBlueprintSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: "Please check the connector settings and fix the highlighted fields.",
        errors: formatFriendlyErrors(parsed.error)
      });
    }

    const created = await createConnector({
      data: parsed.data,
      createdById: req.user.id
    });

    return res.status(201).json({
      success: true,
      message: "Connector blueprint created.",
      data: created
    });
  } catch (error) {
    if (error.code === "P2002") {
      return res.status(409).json({
        success: false,
        message: "A connector with this slug already exists. Choose a different slug."
      });
    }
    next(error);
  }
});

// PUT /admin/connectors/:id
router.put("/:id", validateUuidParam, async (req, res, next) => {
  try {
    const parsed = connectorBlueprintUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: "Please check the connector updates and fix the highlighted fields.",
        errors: formatFriendlyErrors(parsed.error)
      });
    }

    const updated = await updateConnector({
      id: req.params.id,
      data: parsed.data
    });

    if (!updated) {
      return res.status(404).json({
        success: false,
        message: "Connector blueprint not found."
      });
    }

    return res.status(200).json({
      success: true,
      message: "Connector blueprint updated.",
      data: updated
    });
  } catch (error) {
    if (error.code === "P2002") {
      return res.status(409).json({
        success: false,
        message: "Another connector already uses this slug."
      });
    }
    next(error);
  }
});

// DELETE /admin/connectors/:id
router.delete("/:id", validateUuidParam, async (req, res, next) => {
  try {
    const deleted = await deleteConnector(req.params.id);
    if (!deleted) {
      return res.status(404).json({
        success: false,
        message: "Connector blueprint not found."
      });
    }

    return res.status(200).json({
      success: true,
      message: "Connector blueprint deleted.",
      data: deleted
    });
  } catch (error) {
    next(error);
  }
});

export default router;
