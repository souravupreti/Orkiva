import "../config/env.js";
import { env } from "../config/env.js";
import { prisma } from "@orkiva/database";
import {
  CURRENT_KEY_VERSION,
  encryptSecretObject,
  decryptSecretObject
} from "../security/credentials-crypto.js";

// Metadata-only projection: NEVER expose encryptedData, iv, authTag, or plaintext data
const CREDENTIAL_METADATA_SELECT = {
  id: true,
  organizationId: true,
  createdById: true,
  name: true,
  provider: true,
  keyVersion: true,
  createdAt: true,
  updatedAt: true
};

export const createCredential = async ({
  organizationId,
  createdById,
  name,
  provider,
  data
}) => {
  const encrypted = encryptSecretObject(
    data,
    env.credentialsEncryptionKey,
    CURRENT_KEY_VERSION
  );

  return await prisma.credential.create({
    data: {
      organizationId,
      createdById,
      name,
      provider,
      ...encrypted
    },
    select: CREDENTIAL_METADATA_SELECT
  });
};

export const listCredentials = async ({ organizationId }) => {
  return await prisma.credential.findMany({
    where: { organizationId },
    select: CREDENTIAL_METADATA_SELECT,
    orderBy: { createdAt: "desc" }
  });
};

export const getCredentialById = async ({ id, organizationId }) => {
  return await prisma.credential.findFirst({
    where: { id, organizationId },
    select: CREDENTIAL_METADATA_SELECT
  });
};

export const updateCredential = async ({
  id,
  organizationId,
  name,
  provider,
  data
}) => {
  const existing = await prisma.credential.findFirst({
    where: { id, organizationId },
    select: { id: true }
  });

  if (!existing) {
    return null;
  }

  const updateData = {};
  if (name !== undefined) updateData.name = name;
  if (provider !== undefined) updateData.provider = provider;
  if (data !== undefined) {
    const encrypted = encryptSecretObject(
      data,
      env.credentialsEncryptionKey,
      CURRENT_KEY_VERSION
    );
    Object.assign(updateData, encrypted);
  }

  return await prisma.credential.update({
    where: { id },
    data: updateData,
    select: CREDENTIAL_METADATA_SELECT
  });
};

export const deleteCredential = async ({ id, organizationId }) => {
  const existing = await prisma.credential.findFirst({
    where: { id, organizationId },
    select: { id: true }
  });

  if (!existing) {
    return null;
  }

  return await prisma.credential.delete({
    where: { id },
    select: { id: true }
  });
};

// Internal server-side execution helper ONLY (never expose via HTTP API or logs)
export const getDecryptedCredential = async (credentialId, organizationId) => {
  const record = await prisma.credential.findFirst({
    where: {
      id: credentialId,
      organizationId
    },
    select: {
      id: true,
      name: true,
      provider: true,
      encryptedData: true,
      iv: true,
      authTag: true,
      keyVersion: true
    }
  });

  if (!record) {
    throw new Error(`Credential not found in organization: ${credentialId}`);
  }

  const data = decryptSecretObject(record, env.credentialsEncryptionKey);

  return {
    id: record.id,
    name: record.name,
    provider: record.provider,
    keyVersion: record.keyVersion,
    data
  };
};
