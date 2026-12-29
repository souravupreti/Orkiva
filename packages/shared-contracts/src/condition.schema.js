
import { z } from "zod";

// Supported comparison operators
const comparisonSchema = z.enum([
  "EQUALS",
  "NOT_EQUALS",
  "GREATER_THAN",
  "LESS_THAN",
  "GREATER_THAN_OR_EQUAL",
  "LESS_THAN_OR_EQUAL",
  "CONTAINS",
  "EXISTS"
]);

const BLOCKED_PATH_KEYS = new Set(["__proto__", "prototype", "constructor"]);

const isSafeFieldPath = (field) => {
  const parts = field.split(".");
  return parts.every((part) => part.length > 0 && !BLOCKED_PATH_KEYS.has(part));
};

// Individual condition
export const conditionRuleSchema = z.object({
  type: z.literal("rule"),
  field: z.string().trim().min(1).refine(
    isSafeFieldPath,
    "Condition field contains an invalid or unsafe path"
  ),
  comparison: comparisonSchema,
  value: z.unknown().optional()
}).superRefine((rule, ctx) => {
  if (
    rule.comparison !== "EXISTS" &&
    (!("value" in rule) || rule.value === undefined)
  ) {
    ctx.addIssue({
      code: "custom",
      message: "Value is required for this comparison",
      path: ["value"]
    });
  }
});

// Recursive condition group
let conditionSchema;

const conditionGroupSchema = z.object({
  type: z.literal("group"),
  operator: z.enum(["AND", "OR"]),
  conditions: z.array(
    z.lazy(() => conditionSchema)
  ).min(1)
});

// Individual rules OR nested groups
conditionSchema = z.discriminatedUnion("type", [
  conditionRuleSchema,
  conditionGroupSchema
]);

export const conditionGroupSchemaRoot = conditionSchema;
