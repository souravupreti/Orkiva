import express from "express";
import { z } from "zod";
import { prisma } from "@orkiva/database";
import { authenticate } from "../middleware/auth.middleware.js";
import { authorizeOrganization } from "../middleware/authorize-organization.js";

const router = express.Router();

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const roleSchema = z.enum(["OWNER", "ADMIN", "MEMBER", "VIEWER"]);

const organizationSchema = z.object({
  name: z.string().trim().min(2).max(100)
});

const updateOrganizationSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .min(2)
      .max(80)
      .regex(SLUG_PATTERN, "Slug must contain lowercase letters, numbers, and hyphens only")
      .optional()
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field (name or slug) is required"
  });

const addMemberSchema = z
  .object({
    email: z.string().trim().email().max(254).optional(),
    userId: z.string().regex(UUID_PATTERN, "Invalid user ID format").optional(),
    role: roleSchema.default("MEMBER")
  })
  .refine((data) => Boolean(data.email || data.userId), {
    message: "Either email or userId is required"
  });

const updateMemberRoleSchema = z.object({
  role: roleSchema
});

const MEMBER_SELECT = {
  id: true,
  userId: true,
  role: true,
  createdAt: true,
  user: {
    select: {
      id: true,
      name: true,
      email: true
    }
  }
};

const formatZodErrors = (error) =>
  error.issues.map((issue) => ({
    field: issue.path.join("."),
    message: issue.message
  }));

const validateMemberUserId = (req, res, next) => {
  if (!UUID_PATTERN.test(req.params.userId)) {
    return res.status(400).json({
      success: false,
      message: "Invalid user ID format"
    });
  }
  next();
};

// Lock the organization row inside a transaction to serialize OWNER count checks
const lockOrganizationRow = async (tx, organizationId) => {
  await tx.$executeRaw`
    SELECT id FROM "Organization" WHERE id = ${organizationId}::uuid FOR UPDATE
  `;
};

// GET /organizations — list organizations for authenticated user
router.get("/", authenticate, async (req, res, next) => {
  try {
    const memberships = await prisma.organizationMember.findMany({
      where: {
        userId: req.user.id
      },
      select: {
        role: true,
        createdAt: true,
        organization: {
          select: {
            id: true,
            name: true,
            slug: true,
            createdAt: true,
            updatedAt: true
          }
        }
      },
      orderBy: {
        createdAt: "desc"
      }
    });

    const organizations = memberships.map((membership) => ({
      ...membership.organization,
      role: membership.role,
      joinedAt: membership.createdAt
    }));

    return res.status(200).json({
      success: true,
      count: organizations.length,
      organizations
    });
  } catch (error) {
    next(error);
  }
});

// POST /organizations — create organization (creator becomes OWNER)
router.post("/", authenticate, async (req, res, next) => {
  try {
    const result = organizationSchema.safeParse(req.body);

    if (!result.success) {
      return res.status(400).json({
        success: false,
        message: "Invalid organization name"
      });
    }

    const { name } = result.data;

    const baseSlug =
      name
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "org";

    const slug = `${baseSlug}-${Date.now()}`;

    const organization = await prisma.organization.create({
      data: {
        name,
        slug,
        members: {
          create: {
            userId: req.user.id,
            role: "OWNER"
          }
        }
      },
      include: {
        members: true
      }
    });

    return res.status(201).json({
      success: true,
      message: "Organization created successfully",
      organization
    });
  } catch (error) {
    if (error.code === "P2002") {
      return res.status(409).json({
        success: false,
        message: "Organization slug already exists, please try again"
      });
    }

    next(error);
  }
});

// GET /organizations/:organizationId — get organization details
router.get(
  "/:organizationId",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER", "VIEWER"),
  async (req, res, next) => {
    try {
      const organization = await prisma.organization.findUnique({
        where: {
          id: req.params.organizationId
        },
        select: {
          id: true,
          name: true,
          slug: true,
          createdAt: true
        }
      });

      if (!organization) {
        return res.status(404).json({
          success: false,
          message: "Organization not found"
        });
      }

      return res.status(200).json({
        success: true,
        organization
      });
    } catch (error) {
      next(error);
    }
  }
);

// PATCH / PUT /organizations/:organizationId — update organization (OWNER, ADMIN)
const handleUpdateOrganization = async (req, res, next) => {
  try {
    const result = updateOrganizationSchema.safeParse(req.body);

    if (!result.success) {
      return res.status(400).json({
        success: false,
        message: "Invalid organization update data",
        errors: formatZodErrors(result.error)
      });
    }

    const organization = await prisma.organization.update({
      where: {
        id: req.params.organizationId
      },
      data: result.data,
      select: {
        id: true,
        name: true,
        slug: true,
        createdAt: true,
        updatedAt: true
      }
    });

    return res.status(200).json({
      success: true,
      message: "Organization updated successfully",
      organization
    });
  } catch (error) {
    if (error.code === "P2002") {
      return res.status(409).json({
        success: false,
        message: "Organization slug is already taken"
      });
    }

    if (error.code === "P2025") {
      return res.status(404).json({
        success: false,
        message: "Organization not found"
      });
    }

    next(error);
  }
};

router.patch(
  "/:organizationId",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN"),
  handleUpdateOrganization
);

router.put(
  "/:organizationId",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN"),
  handleUpdateOrganization
);

// DELETE /organizations/:organizationId — delete organization (OWNER only)
router.delete(
  "/:organizationId",
  authenticate,
  authorizeOrganization("OWNER"),
  async (req, res, next) => {
    try {
      await prisma.organization.delete({
        where: {
          id: req.params.organizationId
        }
      });

      return res.status(200).json({
        success: true,
        message: "Organization deleted successfully"
      });
    } catch (error) {
      if (error.code === "P2003") {
        return res.status(409).json({
          success: false,
          message:
            "Cannot delete organization with existing workflows or executions"
        });
      }

      if (error.code === "P2025") {
        return res.status(404).json({
          success: false,
          message: "Organization not found"
        });
      }

      next(error);
    }
  }
);

// GET /organizations/:organizationId/members — list members (all roles)
router.get(
  "/:organizationId/members",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER", "VIEWER"),
  async (req, res, next) => {
    try {
      const members = await prisma.organizationMember.findMany({
        where: {
          organizationId: req.params.organizationId
        },
        select: MEMBER_SELECT,
        orderBy: {
          createdAt: "asc"
        }
      });

      return res.status(200).json({
        success: true,
        count: members.length,
        members
      });
    } catch (error) {
      next(error);
    }
  }
);

// POST /organizations/:organizationId/members — add existing user (OWNER, ADMIN)
router.post(
  "/:organizationId/members",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN"),
  async (req, res, next) => {
    try {
      const result = addMemberSchema.safeParse(req.body);

      if (!result.success) {
        return res.status(400).json({
          success: false,
          message: "Invalid member data",
          errors: formatZodErrors(result.error)
        });
      }

      const { email, userId, role } = result.data;

      if (role === "OWNER" && req.membership.role !== "OWNER") {
        return res.status(403).json({
          success: false,
          message: "Only an OWNER can assign the OWNER role"
        });
      }

      const user = await prisma.user.findUnique({
        where: userId ? { id: userId } : { email: email.toLowerCase() },
        select: { id: true, email: true }
      });

      if (!user || (userId && email && user.email !== email.toLowerCase())) {
        return res.status(404).json({
          success: false,
          message: "User not found"
        });
      }

      const member = await prisma.organizationMember.create({
        data: {
          organizationId: req.params.organizationId,
          userId: user.id,
          role
        },
        select: MEMBER_SELECT
      });

      return res.status(201).json({
        success: true,
        message: "Member added successfully",
        member
      });
    } catch (error) {
      if (error.code === "P2002") {
        return res.status(409).json({
          success: false,
          message: "User is already a member of this organization"
        });
      }

      next(error);
    }
  }
);

// PATCH /organizations/:organizationId/members/:userId — update role (OWNER, ADMIN)
router.patch(
  "/:organizationId/members/:userId",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN"),
  validateMemberUserId,
  async (req, res, next) => {
    try {
      const result = updateMemberRoleSchema.safeParse(req.body);

      if (!result.success) {
        return res.status(400).json({
          success: false,
          message: "Invalid role",
          errors: formatZodErrors(result.error)
        });
      }

      const { organizationId, userId } = req.params;
      const { role: newRole } = result.data;

      if (newRole === "OWNER" && req.membership.role !== "OWNER") {
        return res.status(403).json({
          success: false,
          message: "Only an OWNER can promote a member to OWNER"
        });
      }

      const outcome = await prisma.$transaction(async (tx) => {
        await lockOrganizationRow(tx, organizationId);

        const target = await tx.organizationMember.findUnique({
          where: {
            userId_organizationId: {
              userId,
              organizationId
            }
          },
          select: { id: true, role: true }
        });

        if (!target) {
          return {
            status: 404,
            body: { success: false, message: "Member not found" }
          };
        }

        if (target.role === "OWNER" && req.membership.role !== "OWNER") {
          return {
            status: 403,
            body: {
              success: false,
              message: "Admins cannot modify an OWNER"
            }
          };
        }

        if (target.role === "OWNER" && newRole !== "OWNER") {
          const ownerCount = await tx.organizationMember.count({
            where: { organizationId, role: "OWNER" }
          });

          if (ownerCount <= 1) {
            return {
              status: 409,
              body: {
                success: false,
                message: "Cannot demote the last OWNER of the organization"
              }
            };
          }
        }

        const updatedMember = await tx.organizationMember.update({
          where: { id: target.id },
          data: { role: newRole },
          select: MEMBER_SELECT
        });

        return {
          status: 200,
          body: {
            success: true,
            message: "Member role updated successfully",
            member: updatedMember
          }
        };
      });

      return res.status(outcome.status).json(outcome.body);
    } catch (error) {
      next(error);
    }
  }
);

// DELETE /organizations/:organizationId/members/:userId — remove member or self-leave
router.delete(
  "/:organizationId/members/:userId",
  authenticate,
  authorizeOrganization("OWNER", "ADMIN", "MEMBER", "VIEWER"),
  validateMemberUserId,
  async (req, res, next) => {
    try {
      const { organizationId, userId } = req.params;
      const isSelfLeave = userId === req.user.id;

      if (
        !isSelfLeave &&
        req.membership.role !== "OWNER" &&
        req.membership.role !== "ADMIN"
      ) {
        return res.status(403).json({
          success: false,
          message: "You do not have permission to remove other members"
        });
      }

      const outcome = await prisma.$transaction(async (tx) => {
        await lockOrganizationRow(tx, organizationId);

        const target = await tx.organizationMember.findUnique({
          where: {
            userId_organizationId: {
              userId,
              organizationId
            }
          },
          select: { id: true, role: true }
        });

        if (!target) {
          return {
            status: 404,
            body: { success: false, message: "Member not found" }
          };
        }

        if (
          !isSelfLeave &&
          target.role === "OWNER" &&
          req.membership.role !== "OWNER"
        ) {
          return {
            status: 403,
            body: {
              success: false,
              message: "Admins cannot remove an OWNER"
            }
          };
        }

        if (target.role === "OWNER") {
          const ownerCount = await tx.organizationMember.count({
            where: { organizationId, role: "OWNER" }
          });

          if (ownerCount <= 1) {
            return {
              status: 409,
              body: {
                success: false,
                message: "Cannot remove the last OWNER of the organization"
              }
            };
          }
        }

        await tx.organizationMember.delete({
          where: { id: target.id }
        });

        return {
          status: 200,
          body: {
            success: true,
            message: isSelfLeave
              ? "Left organization successfully"
              : "Member removed successfully"
          }
        };
      });

      return res.status(outcome.status).json(outcome.body);
    } catch (error) {
      next(error);
    }
  }
);

export default router;
