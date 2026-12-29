import "../config/env.js";
import { prisma } from "@orkiva/database";

const WORKFLOW_SELECT = {
  id: true,
  name: true,
  description: true,
  definition: true,
  schemaVersion: true,
  isActive: true,
  organizationId: true,
  createdById: true,
  createdAt: true,
  updatedAt: true
};

const WORKFLOW_LIST_SELECT = {
  id: true,
  name: true,
  description: true,
  schemaVersion: true,
  isActive: true,
  organizationId: true,
  createdById: true,
  createdAt: true,
  updatedAt: true
};

const canonicalJson = (value) => {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
};

export const createWorkflow = async ({
  name,
  description,
  definition,
  isActive = true,
  organizationId,
  createdById
}) => {
  return await prisma.$transaction(async (tx) => {
    const workflow = await tx.workflow.create({
      data: {
        name,
        description,
        definition,
        schemaVersion: definition.schemaVersion,
        isActive,
        organizationId,
        createdById
      },
      select: WORKFLOW_SELECT
    });

    await tx.workflowVersion.create({
      data: {
        workflowId: workflow.id,
        organizationId,
        version: 1,
        definition,
        description: "Initial version",
        createdById
      }
    });

    return workflow;
  });
};

export const listWorkflows = async ({ organizationId, page = 1, limit = 20 }) => {
  const skip = (page - 1) * limit;

  const [data, total] = await prisma.$transaction([
    prisma.workflow.findMany({
      where: { organizationId },
      select: WORKFLOW_LIST_SELECT,
      orderBy: { createdAt: "desc" },
      skip,
      take: limit
    }),
    prisma.workflow.count({ where: { organizationId } })
  ]);

  return {
    data,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit)
    }
  };
};

export const getWorkflowById = async ({ id, organizationId }) => {
  return await prisma.workflow.findFirst({
    where: {
      id,
      organizationId
    },
    select: WORKFLOW_SELECT
  });
};

export const REDACTED_SECRET = "[REDACTED]";

export const redactWorkflowDefinition = (definition) => {
  if (!definition || !Array.isArray(definition.nodes)) {
    return definition;
  }

  return {
    ...definition,
    nodes: definition.nodes.map((node) => {
      if (
        node.type === "trigger.webhook" &&
        node.config &&
        typeof node.config.secret === "string" &&
        node.config.secret.length > 0
      ) {
        return {
          ...node,
          config: {
            ...node.config,
            secret: REDACTED_SECRET
          }
        };
      }
      return node;
    })
  };
};

export const redactWorkflow = (workflow) => {
  if (!workflow) {
    return workflow;
  }
  return {
    ...workflow,
    definition: redactWorkflowDefinition(workflow.definition)
  };
};

const preserveRedactedWebhookSecrets = (nextDefinition, existingDefinition) => {
  if (
    !nextDefinition ||
    !Array.isArray(nextDefinition.nodes) ||
    !existingDefinition ||
    !Array.isArray(existingDefinition.nodes)
  ) {
    return nextDefinition;
  }

  const existingById = new Map(
    existingDefinition.nodes.map((node) => [node.id, node])
  );

  return {
    ...nextDefinition,
    nodes: nextDefinition.nodes.map((node) => {
      if (node.type !== "trigger.webhook") {
        return node;
      }

      const prevNode = existingById.get(node.id);
      const prevSecret =
        prevNode?.type === "trigger.webhook" &&
        typeof prevNode.config?.secret === "string"
          ? prevNode.config.secret
          : undefined;

      if (!prevSecret) {
        return node;
      }

      const nextConfig = node.config || {};
      const shouldPreserve =
        nextConfig.secret === REDACTED_SECRET ||
        (!("secret" in nextConfig) && !nextConfig.credentialId);

      if (!shouldPreserve) {
        return node;
      }

      return {
        ...node,
        config: {
          ...nextConfig,
          secret: prevSecret
        }
      };
    })
  };
};

export const updateWorkflow = async ({ id, organizationId, data, updatedById }) => {
  return await prisma.$transaction(async (tx) => {
    const existing = await tx.workflow.findFirst({
      where: { id, organizationId },
      select: { id: true, description: true, definition: true }
    });

    if (!existing) {
      return null;
    }

    const updateData = { ...data };
    let definitionChanged = false;

    if (data.definition) {
      const nextDefinition = preserveRedactedWebhookSecrets(
        data.definition,
        existing.definition
      );
      updateData.definition = nextDefinition;
      updateData.schemaVersion = nextDefinition.schemaVersion;
      definitionChanged =
        canonicalJson(nextDefinition) !== canonicalJson(existing.definition);
    }

    const updated = await tx.workflow.update({
      where: { id },
      data: updateData,
      select: WORKFLOW_SELECT
    });

    if (definitionChanged) {
      const latest = await tx.workflowVersion.findFirst({
        where: { workflowId: id },
        orderBy: { version: "desc" },
        select: { version: true }
      });

      await tx.workflowVersion.create({
        data: {
          workflowId: id,
          organizationId,
          version: (latest?.version ?? 0) + 1,
          definition: updateData.definition,
          description:
            data.description !== undefined
              ? data.description
              : existing.description,
          createdById: updatedById ?? null
        }
      });
    }

    return updated;
  });
};

export const listWorkflowVersions = async ({ workflowId, organizationId }) => {
  const workflow = await prisma.workflow.findFirst({
    where: { id: workflowId, organizationId },
    select: { id: true }
  });

  if (!workflow) {
    return null;
  }

  const versions = await prisma.workflowVersion.findMany({
    where: { workflowId, organizationId },
    select: {
      id: true,
      version: true,
      description: true,
      createdById: true,
      createdAt: true,
      definition: true
    },
    orderBy: { version: "desc" }
  });

  return versions.map(({ definition, ...meta }) => ({
    ...meta,
    nodeCount: Array.isArray(definition?.nodes) ? definition.nodes.length : 0
  }));
};

export const rollbackWorkflowVersion = async ({
  workflowId,
  versionId,
  organizationId,
  updatedById
}) => {
  return await prisma.$transaction(async (tx) => {
    const workflow = await tx.workflow.findFirst({
      where: { id: workflowId, organizationId },
      select: { id: true }
    });

    if (!workflow) {
      return null;
    }

    const target = await tx.workflowVersion.findFirst({
      where: { id: versionId, workflowId, organizationId },
      select: { id: true, version: true, definition: true }
    });

    if (!target) {
      return null;
    }

    const latest = await tx.workflowVersion.findFirst({
      where: { workflowId },
      orderBy: { version: "desc" },
      select: { version: true }
    });

    const newVersion = (latest?.version ?? 0) + 1;
    const restoredDef = target.definition;

    const updatedWorkflow = await tx.workflow.update({
      where: { id: workflowId },
      data: {
        definition: restoredDef,
        schemaVersion: restoredDef?.schemaVersion ?? 1
      },
      select: WORKFLOW_SELECT
    });

    await tx.workflowVersion.create({
      data: {
        workflowId,
        organizationId,
        version: newVersion,
        definition: restoredDef,
        description: `Rolled back to v${target.version}`,
        createdById: updatedById ?? null
      }
    });

    return {
      workflow: updatedWorkflow,
      restoredFromVersion: target.version,
      newVersion
    };
  });
};

export const deleteWorkflow = async ({ id, organizationId }) => {
  const existing = await prisma.workflow.findFirst({
    where: { id, organizationId },
    select: { id: true }
  });

  if (!existing) {
    return null;
  }

  return await prisma.workflow.delete({
    where: { id },
    select: { id: true }
  });
};
