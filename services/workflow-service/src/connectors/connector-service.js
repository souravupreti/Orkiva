import "../config/env.js";
import { prisma } from "@orkiva/database";

const CONNECTOR_SELECT = {
  id: true,
  slug: true,
  name: true,
  description: true,
  category: true,
  authType: true,
  isActive: true,
  inputFields: true,
  requestTemplate: true,
  responseTransform: true,
  createdById: true,
  createdAt: true,
  updatedAt: true
};

export const listConnectors = async ({ activeOnly = false } = {}) => {
  return await prisma.connectorBlueprint.findMany({
    where: activeOnly ? { isActive: true } : undefined,
    select: CONNECTOR_SELECT,
    orderBy: { createdAt: "desc" }
  });
};

export const getConnectorById = async (id) => {
  return await prisma.connectorBlueprint.findUnique({
    where: { id },
    select: CONNECTOR_SELECT
  });
};

export const getActiveConnectorBySlug = async (slug) => {
  return await prisma.connectorBlueprint.findFirst({
    where: { slug, isActive: true },
    select: CONNECTOR_SELECT
  });
};

export const createConnector = async ({ data, createdById }) => {
  return await prisma.connectorBlueprint.create({
    data: {
      slug: data.slug,
      name: data.name,
      description: data.description ?? "",
      category: data.category ?? "action",
      authType: data.authType ?? "none",
      isActive: data.isActive ?? true,
      inputFields: data.inputFields ?? [],
      requestTemplate: data.requestTemplate,
      responseTransform: data.responseTransform ?? "json",
      createdById: createdById ?? null
    },
    select: CONNECTOR_SELECT
  });
};

export const updateConnector = async ({ id, data }) => {
  const existing = await prisma.connectorBlueprint.findUnique({
    where: { id },
    select: { id: true }
  });

  if (!existing) {
    return null;
  }

  return await prisma.connectorBlueprint.update({
    where: { id },
    data,
    select: CONNECTOR_SELECT
  });
};

export const deleteConnector = async (id) => {
  const existing = await prisma.connectorBlueprint.findUnique({
    where: { id },
    select: { id: true }
  });

  if (!existing) {
    return null;
  }

  return await prisma.connectorBlueprint.delete({
    where: { id },
    select: { id: true, slug: true }
  });
};
