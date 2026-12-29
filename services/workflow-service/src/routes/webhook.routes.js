import crypto from "node:crypto";
import express from "express";
import { workflowSchema, getExecutionOrder } from "@orkiva/shared-contracts";
import { prisma } from "@orkiva/database";
import { env } from "../config/env.js";
import { getRedisClient } from "../config/redis.js";
import {
  extractIdempotencyKey,
  buildIdempotencyRedisKey,
  claimIdempotencyKey,
  finalizeIdempotencyKey,
  releaseIdempotencyKey
} from "../webhook/idempotency.js";
import { addWorkflowJob } from "../queue/workflow-producer.js";
import { getDecryptedCredential } from "../credentials/credential-service.js";

const router = express.Router();

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SENSITIVE_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "x-webhook-secret"
]);

const sanitizeHeaders = (headers = {}) => {
  const safe = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!SENSITIVE_HEADERS.has(key.toLowerCase())) {
      safe[key.toLowerCase()] = value;
    }
  }
  return safe;
};

const secretsMatch = (expected, provided) => {
  if (typeof expected !== "string" || typeof provided !== "string") {
    return false;
  }

  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");

  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
};

// POST /webhooks/:workflowId — public webhook trigger endpoint
router.post("/:workflowId", async (req, res, next) => {
  try {
    const { workflowId } = req.params;

    if (!UUID_PATTERN.test(workflowId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid workflow ID format"
      });
    }

    const idempotency = extractIdempotencyKey(req.headers);
    if (!idempotency.valid) {
      return res.status(400).json({
        success: false,
        message: idempotency.error
      });
    }

    const workflow = await prisma.workflow.findUnique({
      where: { id: workflowId },
      select: {
        id: true,
        organizationId: true,
        createdById: true,
        isActive: true,
        definition: true
      }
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
        message: "Workflow is inactive and cannot be triggered"
      });
    }

    const defResult = workflowSchema.safeParse(workflow.definition);
    if (!defResult.success) {
      return res.status(400).json({
        success: false,
        message: "Stored workflow definition is invalid"
      });
    }

    try {
      getExecutionOrder(defResult.data);
    } catch (error) {
      return res.status(400).json({
        success: false,
        message: error.message
      });
    }

    const triggerNode = defResult.data.nodes.find(
      (node) => node.id === defResult.data.triggerNodeId
    );

    if (!triggerNode || triggerNode.type !== "trigger.webhook") {
      return res.status(409).json({
        success: false,
        message: "Workflow does not have a webhook trigger configured"
      });
    }

    let configuredSecret = triggerNode.config?.secret;

    if (triggerNode.config?.credentialId) {
      let credential;
      try {
        credential = await getDecryptedCredential(
          triggerNode.config.credentialId,
          workflow.organizationId
        );
      } catch {
        return res.status(409).json({
          success: false,
          message: "Webhook credential could not be resolved"
        });
      }
      configuredSecret =
        typeof credential.data?.secret === "string"
          ? credential.data.secret
          : undefined;
    }

    if (configuredSecret) {
      const providedSecret = req.headers["x-webhook-secret"];
      if (!secretsMatch(configuredSecret, providedSecret)) {
        return res.status(401).json({
          success: false,
          message: "Invalid webhook secret"
        });
      }
    }

    const triggerInput = {
      body: req.body ?? {},
      query: req.query ?? {},
      headers: sanitizeHeaders(req.headers)
    };

    if (!idempotency.present) {
      const queued = await addWorkflowJob(defResult.data, triggerInput, {
        workflowId: workflow.id,
        organizationId: workflow.organizationId,
        triggeredById: workflow.createdById
      });

      return res.status(202).json({
        success: true,
        message: "Webhook accepted and workflow queued",
        data: {
          executionId: queued.executionId,
          jobId: queued.jobId,
          status: "PENDING"
        }
      });
    }

    const redis = await getRedisClient();
    const redisKey = buildIdempotencyRedisKey(workflow.id, idempotency.key);
    const ttlSeconds = env.webhookIdempotencyTtlSeconds;

    const claim = await claimIdempotencyKey(redis, redisKey, ttlSeconds);

    if (!claim.claimed) {
      if (claim.inProgress) {
        return res.status(409).json({
          success: false,
          error: "Duplicate webhook delivery is currently being processed"
        });
      }

      return res.status(200).json({
        success: true,
        message: "Duplicate webhook delivery ignored",
        data: {
          executionId: claim.record.executionId,
          status: claim.record.status,
          deduplicated: true
        }
      });
    }

    let queued;
    try {
      queued = await addWorkflowJob(defResult.data, triggerInput, {
        workflowId: workflow.id,
        organizationId: workflow.organizationId,
        triggeredById: workflow.createdById
      });
      await finalizeIdempotencyKey(
        redis,
        redisKey,
        { executionId: queued.executionId, status: "PENDING" },
        ttlSeconds
      );
    } catch (error) {
      await releaseIdempotencyKey(redis, redisKey).catch(() => {});
      throw error;
    }

    return res.status(202).json({
      success: true,
      message: "Webhook accepted and workflow queued",
      data: {
        executionId: queued.executionId,
        jobId: queued.jobId,
        status: "PENDING",
        deduplicated: false
      }
    });
  } catch (error) {
    next(error);
  }
});

export default router;
