
import { z } from "zod";
import { registerNode } from "./node-registry.js";
import { conditionGroupSchemaRoot, loopNodeConfigSchema } from "@orkiva/shared-contracts";
import { evaluateConditionGroup } from "../engine/condition-group-evaluator.js";
import { httpRequestNode } from "../nodes/http-request.node.js";
import { sendEmailNode } from "../nodes/send-email.node.js";
import { llmNode } from "../nodes/llm.node.js";
import { connectorNode } from "../nodes/connector.node.js";
import { validateScheduleConfig } from "../schedule/cron-validator.js";

// Manual trigger
registerNode({
  type: "trigger.manual",
  category: "trigger",
  name: "Manual Trigger",
  description: "Starts a workflow manually",

  configSchema: z.object({}),

  async execute(config, context) {
    return {
      started: true,
      input: context.input
    };
  }
});

// Webhook trigger
registerNode({
  type: "trigger.webhook",
  category: "trigger",
  name: "Webhook Trigger",
  description: "Starts a workflow from an incoming HTTP webhook",

  configSchema: z.object({
    secret: z.string().min(1).max(200).optional(),
    credentialId: z
      .string()
      .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
      .optional()
  }),

  async execute(config, context) {
    return {
      started: true,
      webhook: context.input
    };
  }
});

// Schedule (cron) trigger
registerNode({
  type: "trigger.schedule",
  category: "trigger",
  name: "Schedule Trigger",
  description: "Starts a workflow automatically on a cron schedule",

  configSchema: z
    .object({
      cron: z.string().trim().min(1).max(100),
      timezone: z.string().trim().min(1).max(100).default("UTC"),
      input: z.record(z.string(), z.unknown()).optional()
    })
    .superRefine((cfg, ctx) => {
      try {
        validateScheduleConfig({ cron: cfg.cron, timezone: cfg.timezone });
      } catch (error) {
        ctx.addIssue({
          code: "custom",
          message: error.message,
          path: ["cron"]
        });
      }
    }),

  async execute(config, context) {
    return {
      started: true,
      triggerType: "SCHEDULE",
      schedule: {
        cron: config.cron,
        timezone: config.timezone
      },
      input: context.input
    };
  }
});

// Log message action
registerNode({
  type: "action.log",
  category: "action",
  name: "Log Message",
  description: "Writes a message to the execution log",

  configSchema: z.object({
    message: z.string().min(1).max(500)
  }),

  async execute(config) {
    return {
      success: true,
      message: config.message
    };
  }
});

// HTTP Request action
registerNode(httpRequestNode);

// Send Email action
registerNode(sendEmailNode);

// AI / LLM action
registerNode(llmNode);

// Generic admin-registered connector action
registerNode(connectorNode);

// For-Each loop logic node (executed by workflow-executor over connected downstream steps)
registerNode({
  type: "logic.loop",
  category: "logic",
  name: "Repeat for Each Item",
  description: "Iterates over an array and executes downstream steps once per item",

  configSchema: loopNodeConfigSchema,

  async execute(config, context, runtime = {}) {
    return (
      runtime.loopSummary ?? {
        itemsCount: 0,
        itemAlias: config.itemAlias || "item",
        completedCount: 0,
        results: []
      }
    );
  }
});

// Merge (fan-in) logic node
registerNode({
  type: "logic.merge",
  category: "logic",
  name: "Merge Branches",
  description: "Waits for upstream branches and combines their outputs",

  configSchema: z.object({
    mode: z.enum(["wait_all", "first_completed"]).default("wait_all")
  }),

  async execute(config, context, runtime = {}) {
    const parents = Array.isArray(runtime.mergeParents)
      ? runtime.mergeParents
      : [];

    const selected =
      config.mode === "first_completed" ? parents.slice(0, 1) : parents;

    const merged = {};
    for (const parent of selected) {
      merged[parent.nodeId] = parent.output;
    }

    return {
      mode: config.mode,
      merged,
      count: selected.length
    };
  }
});

// IF condition node
registerNode({
  type: "condition.if",
  category: "condition",
  name: "IF Condition",
  description: "Evaluates a condition and selects a branch",

  configSchema: z.object({
    condition: conditionGroupSchemaRoot
  }),

  async execute(config, context) {
    const result = evaluateConditionGroup(
      config.condition,
      context
    );

    return {
      result
    };
  }
});
