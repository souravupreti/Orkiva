import express from "express";
import { z } from "zod";
import { authenticate } from "../middleware/auth.middleware.js";
import { authorizeOrganization } from "../middleware/authorize-organization.js";
import {
  createCredential,
  listCredentials,
  getCredentialById,
  updateCredential,
  deleteCredential
} from "../credentials/credential-service.js";

const router = express.Router();

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const providerSchema = z.enum([
  "webhook",
  "smtp",
  "http_bearer",
  "http_basic",
  "http_api_key",
  "openai",
  "gemini",
  "groq",
  "custom"
]);

const createCredentialSchema = z.object({
  name: z.string().trim().min(2).max(100),
  provider: providerSchema,
  data: z.record(z.string(), z.unknown()).refine(
    (obj) => Object.keys(obj).length > 0,
    "Credential data cannot be empty"
  )
});

const updateCredentialSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    provider: providerSchema.optional(),
    data: z
      .record(z.string(), z.unknown())
      .refine((obj) => Object.keys(obj).length > 0, "Credential data cannot be empty")
      .optional()
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field is required to update"
  });

const validateUuidParam = (req, res, next) => {
  if (!UUID_PATTERN.test(req.params.id)) {
    return res.status(400).json({
      success: false,
      message: "Invalid credential ID format"
    });
  }
  next();
};

const formatZodErrors = (error) =>
  error.issues.map((issue) => ({
    field: issue.path.join("."),
    message: issue.message
  }));

// POST /credentials (OWNER, ADMIN)
router.post(
  "/",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN"),
  async (req, res, next) => {
    try {
      const result = createCredentialSchema.safeParse(req.body);
      if (!result.success) {
        return res.status(400).json({
          success: false,
          message: "Invalid credential data",
          errors: formatZodErrors(result.error)
        });
      }

      const credential = await createCredential({
        organizationId: req.organizationId,
        createdById: req.user.id,
        ...result.data
      });

      return res.status(201).json({
        success: true,
        message: "Credential created successfully",
        data: credential
      });
    } catch (error) {
      if (error.code === "P2002") {
        return res.status(409).json({
          success: false,
          message: "A credential with this name already exists in this organization"
        });
      }
      next(error);
    }
  }
);

// GET /credentials (all 4 roles — metadata only)
router.get(
  "/",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER", "VIEWER"),
  async (req, res, next) => {
    try {
      const credentials = await listCredentials({
        organizationId: req.organizationId
      });

      return res.status(200).json({
        success: true,
        count: credentials.length,
        data: credentials
      });
    } catch (error) {
      next(error);
    }
  }
);

// GET /credentials/:id (all 4 roles — metadata only)
router.get(
  "/:id",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER", "VIEWER"),
  validateUuidParam,
  async (req, res, next) => {
    try {
      const credential = await getCredentialById({
        id: req.params.id,
        organizationId: req.organizationId
      });

      if (!credential) {
        return res.status(404).json({
          success: false,
          message: "Credential not found"
        });
      }

      return res.status(200).json({
        success: true,
        data: credential
      });
    } catch (error) {
      next(error);
    }
  }
);

// PATCH /credentials/:id (OWNER, ADMIN)
router.patch(
  "/:id",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN"),
  validateUuidParam,
  async (req, res, next) => {
    try {
      const result = updateCredentialSchema.safeParse(req.body);
      if (!result.success) {
        return res.status(400).json({
          success: false,
          message: "Invalid credential update data",
          errors: formatZodErrors(result.error)
        });
      }

      const credential = await updateCredential({
        id: req.params.id,
        organizationId: req.organizationId,
        ...result.data
      });

      if (!credential) {
        return res.status(404).json({
          success: false,
          message: "Credential not found"
        });
      }

      return res.status(200).json({
        success: true,
        message: "Credential updated successfully",
        data: credential
      });
    } catch (error) {
      if (error.code === "P2002") {
        return res.status(409).json({
          success: false,
          message: "A credential with this name already exists in this organization"
        });
      }
      next(error);
    }
  }
);

// DELETE /credentials/:id (OWNER, ADMIN)
router.delete(
  "/:id",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN"),
  validateUuidParam,
  async (req, res, next) => {
    try {
      const deleted = await deleteCredential({
        id: req.params.id,
        organizationId: req.organizationId
      });

      if (!deleted) {
        return res.status(404).json({
          success: false,
          message: "Credential not found"
        });
      }

      return res.status(200).json({
        success: true,
        message: "Credential deleted successfully",
        data: deleted
      });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
