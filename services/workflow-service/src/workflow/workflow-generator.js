import "../registry/register-builtins.js";
import { z } from "zod";
import { workflowSchema, getExecutionOrder } from "@orkiva/shared-contracts";
import { getAllNodes, getNode, hasNode } from "../registry/node-registry.js";
import { validateScheduleConfig } from "../schedule/cron-validator.js";
import {
  DEFAULT_MODELS,
  invokeLlmProvider
} from "../nodes/llm.node.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAX_REPAIR_ATTEMPTS = 1;

export const generateWorkflowInputSchema = z.object({
  prompt: z.string().trim().min(5, "Prompt must be at least 5 characters").max(4000),
  provider: z.enum(["groq", "openai", "gemini", "mock"]).optional(),
  model: z.string().trim().min(1).max(100).optional(),
  credentialId: z.string().regex(UUID_PATTERN, "Invalid credential ID format").optional(),
  timeoutMs: z.number().int().min(500).max(30000).default(20000)
});

export class WorkflowGenerationError extends Error {
  constructor(statusCode, message, errors = null) {
    super(message);
    this.name = "WorkflowGenerationError";
    this.statusCode = statusCode;
    this.errors = errors;
  }
}

const NODE_CONFIG_HINTS = {
  "trigger.manual": "{}",
  "trigger.webhook": '{ "credentialId"?: "<uuid>" } (omit secret; never invent API keys)',
  "trigger.schedule": '{ "cron": "0 9 * * *", "timezone": "UTC", "input"?: {} }',
  "action.log": '{ "message": "string" }',
  "action.http_request":
    '{ "url": "https://example.com/hook", "method": "GET"|"POST"|"PUT"|"PATCH"|"DELETE", "headers"?: {}, "body"?: {}, "timeoutMs"?: 5000 }',
  "action.send_email":
    '{ "provider"?: "mock"|"smtp", "credentialId"?: "<uuid>", "to": "sales@example.com or {{trigger.body.email}}", "subject": "string", "body": "string" }',
  "action.llm":
    '{ "provider": "groq"|"openai"|"gemini"|"mock", "model"?: "string", "prompt": "string", "systemPrompt"?: "string", "temperature"?: 0.2, "maxTokens"?: 512 }',
  "logic.merge":
    '{ "mode": "wait_all"|"first_completed" }',
  "condition.if":
    '{ "condition": { "type": "group", "operator": "AND"|"OR", "conditions": [{ "type": "rule", "field": "trigger.body.score", "comparison": "EQUALS"|"NOT_EQUALS"|"GREATER_THAN"|"LESS_THAN"|"CONTAINS"|"EXISTS", "value": 10 }] } }'
};

export const buildGeneratorSystemPrompt = () => {
  const catalogLines = getAllNodes().map((node) => {
    const hint = NODE_CONFIG_HINTS[node.type] ?? "{}";
    return `- ${node.type} (${node.category}): ${node.description}. config: ${hint}`;
  });

  return [
    "You are Orkiva's workflow generator. Convert the user's request into a single valid Orkiva workflow JSON draft.",
    "Return JSON ONLY. Do NOT include markdown fences, prose, explanations, or comments.",
    "",
    "Registered node types (use ONLY these exact types):",
    ...catalogLines,
    "",
    "Required JSON shape:",
    JSON.stringify({
      name: "Short workflow name (2-100 chars)",
      description: "One-sentence summary (<= 500 chars)",
      definition: {
        schemaVersion: 1,
        name: "Same short workflow name",
        triggerNodeId: "trigger_1",
        nodes: [
          {
            id: "trigger_1",
            type: "trigger.manual",
            name: "Manual Trigger",
            config: {}
          }
        ],
        edges: [
          {
            id: "edge_1",
            source: "trigger_1",
            target: "action_1"
          }
        ]
      }
    }),
    "",
    "Rules:",
    "- schemaVersion MUST be 1.",
    "- Every node id must be unique and non-empty.",
    "- triggerNodeId must match a node whose type starts with 'trigger.'.",
    "- Only condition.if edges may set sourceHandle ('true' or 'false'), and condition.if edges MUST set sourceHandle.",
    "- Graph must be a valid DAG with no cycles and no duplicate branch handles.",
    "- Reference earlier outputs using {{trigger.body.field}} or {{steps.<nodeId>.<field>}}.",
    "- NEVER include plaintext secrets, API keys, or fake credential UUIDs.",
    "- Use valid 5-field cron expressions and valid IANA timezones (e.g. 'UTC', 'Asia/Kolkata') for trigger.schedule."
  ].join("\n");
};

export const extractJsonObject = (rawText) => {
  if (typeof rawText !== "string" || !rawText.trim()) {
    throw new Error("LLM returned an empty response");
  }

  let cleaned = rawText.trim();

  // Strip accidental ```json ... ``` or ``` ... ``` markdown fences
  const fenceMatch = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }

  try {
    return JSON.parse(cleaned);
  } catch (firstError) {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error(`Invalid JSON output: ${firstError.message}`);
  }
};

const addAutoLayoutPositions = (definition) => ({
  ...definition,
  nodes: definition.nodes.map((node, index) => {
    const hasPos =
      node.position &&
      typeof node.position.x === "number" &&
      Number.isFinite(node.position.x) &&
      typeof node.position.y === "number" &&
      Number.isFinite(node.position.y);

    if (hasPos) {
      return node;
    }

    return {
      ...node,
      position: {
        x: 160 + (index % 3) * 260,
        y: 120 + Math.floor(index / 3) * 160
      }
    };
  })
});

export const validateGeneratedDraft = (rawCandidate) => {
  const errors = [];
  const warnings = [];

  if (!rawCandidate || typeof rawCandidate !== "object" || Array.isArray(rawCandidate)) {
    return {
      ok: false,
      errors: [{ field: "root", message: "Generated output must be a JSON object" }],
      warnings
    };
  }

  const rawDef = rawCandidate.definition;
  if (!rawDef || typeof rawDef !== "object" || Array.isArray(rawDef)) {
    return {
      ok: false,
      errors: [{ field: "definition", message: "Missing or invalid definition object" }],
      warnings
    };
  }

  const draftName =
    typeof rawCandidate.name === "string" && rawCandidate.name.trim()
      ? rawCandidate.name.trim()
      : typeof rawDef.name === "string"
        ? rawDef.name.trim()
        : "";

  const draftDescription =
    typeof rawCandidate.description === "string"
      ? rawCandidate.description.trim().slice(0, 500)
      : typeof rawDef.description === "string"
        ? rawDef.description.trim().slice(0, 500)
        : undefined;

  if (draftName.length < 2 || draftName.length > 100) {
    errors.push({
      field: "name",
      message: "Workflow name must be between 2 and 100 characters"
    });
  }

  // 1. Validate definition against shared workflowSchema
  const defWithDefaults = {
    ...rawDef,
    schemaVersion: rawDef.schemaVersion ?? 1,
    name: typeof rawDef.name === "string" && rawDef.name.trim() ? rawDef.name.trim() : draftName
  };

  const schemaResult = workflowSchema.safeParse(defWithDefaults);
  if (!schemaResult.success) {
    for (const issue of schemaResult.error.issues) {
      errors.push({
        field: `definition.${issue.path.join(".")}`,
        message: issue.message
      });
    }
    return { ok: false, errors, warnings };
  }

  const definition = schemaResult.data;

  // 2. Validate DAG (cycles, self-loops, missing nodes)
  try {
    getExecutionOrder(definition);
  } catch (error) {
    errors.push({
      field: "definition.edges",
      message: error.message
    });
  }

  // 3. Validate node types are registered & check node configs
  for (const node of definition.nodes) {
    if (!hasNode(node.type)) {
      errors.push({
        field: `definition.nodes.${node.id}.type`,
        message: `Unsupported node type: ${node.type}`
      });
      continue;
    }

    if (node.type === "trigger.schedule") {
      try {
        validateScheduleConfig({
          cron: node.config?.cron,
          timezone: node.config?.timezone ?? "UTC"
        });
      } catch (error) {
        errors.push({
          field: `definition.nodes.${node.id}.config`,
          message: error.message
        });
      }
    }

    const registered = getNode(node.type);
    const configResult = registered.configSchema.safeParse(node.config ?? {});
    if (!configResult.success) {
      for (const issue of configResult.error.issues) {
        errors.push({
          field: `definition.nodes.${node.id}.config.${issue.path.join(".")}`,
          message: issue.message
        });
      }
    } else if (
      node.type === "action.llm" &&
      configResult.data.provider !== "mock" &&
      !configResult.data.credentialId
    ) {
      warnings.push(
        `Node "${node.name}" (${node.id}) uses provider "${configResult.data.provider}" without a credentialId. Select a credential before running.`
      );
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors, warnings };
  }

  return {
    ok: true,
    draft: {
      name: draftName,
      description: draftDescription || undefined,
      definition: addAutoLayoutPositions(definition)
    },
    errors: [],
    warnings
  };
};

const buildMockDraft = (prompt) => {
  const lower = prompt.toLowerCase();
  const isSchedule = /\b(schedule|cron|daily|hourly|every day|every morning|every hour|weekly)\b/.test(lower);
  const isWebhook = /\b(webhook|incoming|form|submission|payload)\b/.test(lower);
  const wantsHttp = /\b(http|api|crm|fetch|sync|post|webhook call)\b/.test(lower);
  const wantsLlm = /\b(ai|llm|summar|classify|draft|groq|openai|gemini|gpt|llama)\b/.test(lower);
  const wantsEmail = /\b(email|mail|notify|send alert|inbox)\b/.test(lower);

  const triggerNode = isSchedule
    ? {
        id: "trigger_1",
        type: "trigger.schedule",
        name: "Schedule Trigger",
        config: { cron: "0 9 * * *", timezone: "UTC" }
      }
    : isWebhook
      ? {
          id: "trigger_1",
          type: "trigger.webhook",
          name: "Webhook Trigger",
          config: {}
        }
      : {
          id: "trigger_1",
          type: "trigger.manual",
          name: "Manual Trigger",
          config: {}
        };

  const nodes = [triggerNode];
  const edges = [];
  let prevId = triggerNode.id;

  const pushAction = (id, type, name, config) => {
    nodes.push({ id, type, name, config });
    edges.push({ id: `edge_${edges.length + 1}`, source: prevId, target: id });
    prevId = id;
  };

  if (wantsHttp) {
    pushAction("http_1", "action.http_request", "Call External API", {
      url: "https://example.com/api/items",
      method: "POST",
      body: { source: "orkiva", payload: "{{trigger.body}}" },
      timeoutMs: 5000
    });
  }

  if (wantsLlm) {
    pushAction("llm_1", "action.llm", "AI Summary", {
      provider: "mock",
      prompt: `Summarize the incoming data for: ${prompt.slice(0, 120)}`
    });
  }

  if (wantsEmail) {
    pushAction("email_1", "action.send_email", "Send Email", {
      to: "team@example.com",
      subject: "Orkiva Workflow Notification",
      body: wantsLlm ? "{{steps.llm_1.text}}" : "Workflow triggered successfully."
    });
  }

  if (nodes.length === 1) {
    pushAction("log_1", "action.log", "Log Event", {
      message: `Generated draft: ${prompt.slice(0, 80)}`
    });
  }

  const shortName = prompt.replace(/\s+/g, " ").trim().slice(0, 60);
  const name = shortName.length >= 2 ? shortName : "Generated Workflow";

  return JSON.stringify({
    name,
    description: `Mock-generated workflow draft for: ${shortName}`,
    definition: {
      schemaVersion: 1,
      name,
      triggerNodeId: triggerNode.id,
      nodes,
      edges
    }
  });
};

export const generateWorkflowDraft = async (
  rawInput,
  { organizationId, llmCaller = invokeLlmProvider } = {}
) => {
  const parsed = generateWorkflowInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new WorkflowGenerationError(
      400,
      "Invalid workflow generation request",
      parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        message: issue.message
      }))
    );
  }

  const input = parsed.data;
  const provider = input.provider ?? "groq";
  const model = input.model || DEFAULT_MODELS[provider];

  if (provider !== "mock" && !input.credentialId) {
    throw new WorkflowGenerationError(
      400,
      `credentialId is required for LLM provider "${provider}"`
    );
  }

  if (provider !== "mock" && !organizationId) {
    throw new WorkflowGenerationError(
      400,
      "Organization context is required to resolve LLM credential"
    );
  }

  const systemPrompt = buildGeneratorSystemPrompt();

  const callModel = async (userPrompt) => {
    if (provider === "mock") {
      return {
        provider: "mock",
        model,
        text: buildMockDraft(input.prompt)
      };
    }

    try {
      return await llmCaller({
        provider,
        model,
        prompt: userPrompt,
        systemPrompt,
        credentialId: input.credentialId,
        organizationId,
        temperature: 0.1,
        maxTokens: 2048,
        timeoutMs: input.timeoutMs
      });
    } catch (error) {
      const msg = error?.message || "LLM generation failed";
      if (msg.startsWith("Credential not found in organization:")) {
        throw new WorkflowGenerationError(404, "Credential not found");
      }
      if (msg.startsWith("credentialId is required") || msg.startsWith("Credential is missing")) {
        throw new WorkflowGenerationError(400, msg);
      }
      if (msg.includes("timed out")) {
        throw new WorkflowGenerationError(504, msg);
      }
      throw new WorkflowGenerationError(502, msg);
    }
  };

  let lastRawText = "";
  let lastErrors = [];
  let repaired = false;

  for (let attempt = 0; attempt <= MAX_REPAIR_ATTEMPTS; attempt++) {
    const userPrompt =
      attempt === 0
        ? `Create an Orkiva workflow for this request:\n${input.prompt}`
        : [
            `Original request: ${input.prompt}`,
            "",
            "Your previous output failed validation:",
            ...lastErrors.map((e) => `- ${e.field}: ${e.message}`),
            "",
            "Previous invalid output:",
            lastRawText.slice(0, 4000),
            "",
            "Fix ALL validation errors and return ONLY the corrected JSON object (no markdown fences)."
          ].join("\n");

    const response = await callModel(userPrompt);
    lastRawText = response?.text ?? "";

    let candidate;
    try {
      candidate = extractJsonObject(lastRawText);
    } catch (parseError) {
      lastErrors = [{ field: "json", message: parseError.message }];
      repaired = attempt === 0 && provider !== "mock";
      continue;
    }

    const validation = validateGeneratedDraft(candidate);
    if (validation.ok) {
      return {
        ...validation.draft,
        provider: response?.provider || provider,
        model: response?.model || model,
        repaired: attempt > 0,
        warnings: validation.warnings
      };
    }

    lastErrors = validation.errors;
    repaired = attempt === 0;
  }

  throw new WorkflowGenerationError(
    422,
    "Generated workflow failed validation after repair attempt",
    lastErrors
  );
};
