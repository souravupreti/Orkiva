import { prisma } from "@orkiva/database";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const authorizeOrganization = (...allowedRoles) => {
  return async (req, res, next) => {
    try {
      const organizationId =
        req.headers["x-organization-id"] ||
        req.query.organizationId ||
        req.params.organizationId;

      if (!organizationId) {
        return res.status(400).json({
          success: false,
          message: "Organization ID is required (x-organization-id header)"
        });
      }

      if (
        typeof organizationId !== "string" ||
        !UUID_PATTERN.test(organizationId)
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid organization ID format"
        });
      }

      const membership = await prisma.organizationMember.findUnique({
        where: {
          userId_organizationId: {
            userId: req.user.id,
            organizationId
          }
        }
      });

      if (!membership) {
        return res.status(403).json({
          success: false,
          message: "You are not a member of this organization"
        });
      }

      if (!allowedRoles.includes(membership.role)) {
        return res.status(403).json({
          success: false,
          message: "You do not have permission to perform this action"
        });
      }

      req.organizationId = organizationId;
      req.membership = membership;

      next();
    } catch (error) {
      next(error);
    }
  };
};
