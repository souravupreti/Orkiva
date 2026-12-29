
import { z } from "zod";

const VALID_NODE_TYPE_PATTERN = /^(trigger|action|condition|logic)(\.[a-z0-9_]+)?$/;

export const MAX_LOOP_ITEMS = 50;

const BLOCKED_LOOP_ALIASES = new Set([
  "__proto__",
  "prototype",
  "constructor",
  "loop",
  "input",
  "trigger",
  "steps"
]);

export const loopNodeConfigSchema = z.object({
  itemsPath: z
    .string()
    .trim()
    .min(1, "itemsPath is required")
    .max(200)
    .refine(
      (path) =>
        path
          .split(".")
          .every(
            (part) =>
              part.length > 0 &&
              part !== "__proto__" &&
              part !== "prototype" &&
              part !== "constructor"
          ),
      "Unsafe or invalid itemsPath"
    ),
  itemAlias: z
    .string()
    .trim()
    .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, "itemAlias must be a valid identifier")
    .max(50)
    .refine((alias) => !BLOCKED_LOOP_ALIASES.has(alias), "Reserved itemAlias is not allowed")
    .default("item")
});

export const workflowNodePositionSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite()
});

// Supported workflow node types
export const workflowNodeSchema = z.object({
  id: z.string().trim().min(1),
  type: z.string().regex(
    VALID_NODE_TYPE_PATTERN,
    "Invalid node type. Must be trigger, action, condition, or <category>.<name>"
  ),
  name: z.string().trim().min(1),
  config: z.record(z.string(), z.unknown()).default({}),
  position: workflowNodePositionSchema.optional()
});

// Connections between workflow nodes
export const workflowEdgeSchema = z.object({
  id: z.string().trim().min(1),
  source: z.string().trim().min(1),
  target: z.string().trim().min(1),
  sourceHandle: z.enum(["true", "false"]).optional()
});

// Complete workflow structure
export const workflowSchema = z.object({
  schemaVersion: z.literal(1),
  name: z.string().min(2).max(100),
  description: z.string().optional(),
  triggerNodeId: z.string().min(1),
  nodes: z.array(workflowNodeSchema).min(1),
  edges: z.array(workflowEdgeSchema).default([])
}).superRefine((workflow, ctx) => {
  const nodeIds = workflow.nodes.map(node => node.id);
  const uniqueIds = new Set(nodeIds);

  // Check duplicate node IDs
  if (uniqueIds.size !== nodeIds.length) {
    ctx.addIssue({
      code: "custom",
      message: "Duplicate node IDs are not allowed",
      path: ["nodes"]
    });
  }

  const nodesById = new Map(
    workflow.nodes.map(node => [node.id, node])
  );

  // Check trigger node
  const trigger = nodesById.get(workflow.triggerNodeId);

  if (
  !trigger ||
  !(trigger.type === "trigger" || trigger.type.startsWith("trigger."))
)  {
    ctx.addIssue({
      code: "custom",
      message: "Invalid triggerNodeId",
      path: ["triggerNodeId"]
    });
  }

  const usedBranches = new Set();

  // Validate workflow edges
  for (const edge of workflow.edges) {
    const sourceNode = nodesById.get(edge.source);
    const targetNode = nodesById.get(edge.target);

    if (!sourceNode) {
      ctx.addIssue({
        code: "custom",
        message: `Source node ${edge.source} does not exist`,
        path: ["edges"]
      });
      continue;
    }

    if (!targetNode) {
      ctx.addIssue({
        code: "custom",
        message: `Target node ${edge.target} does not exist`,
        path: ["edges"]
      });
    }

    if (
  sourceNode.type === "condition" ||
  sourceNode.type === "condition.if"
)  {
      if (!edge.sourceHandle) {
        ctx.addIssue({
          code: "custom",
          message: `Condition edge ${edge.id} must have a sourceHandle`,
          path: ["edges"]
        });
        continue;
      }

      const branchKey = `${edge.source}:${edge.sourceHandle}`;

      if (usedBranches.has(branchKey)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate ${edge.sourceHandle} branch`,
          path: ["edges"]
        });
      }

      usedBranches.add(branchKey);
    } else if (edge.sourceHandle) {
      ctx.addIssue({
        code: "custom",
        message: `Non-condition node ${edge.source} cannot have a sourceHandle`,
        path: ["edges"]
      });
    }
  }
});
