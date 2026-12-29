import "../registry/register-builtins.js";
import { z } from "zod";
import { workflowSchema, getExecutionOrder } from "@orkiva/shared-contracts";
import { getAllNodes, getNode, hasNode } from "../registry/node-registry.js";
import { validateScheduleConfig } from "../schedule/cron-validator.js";
import {
  DEFAULT_MODELS,
  invokeLlmProvider
} from "../nodes/llm.node.js";
import { listConnectors } from "../connectors/connector-service.js";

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
  "action.connector":
    '{ "slug": "<connector_slug>", "credentialId"?: "<uuid>", "config": { "<field>": "value" } }',
  "logic.merge":
    '{ "mode": "wait_all"|"first_completed" }',
  "logic.loop":
    '{ "itemsPath": "steps.http_1.body.rows (or trigger.items)", "itemAlias"?: "item" } — runs connected downstream steps once per array item (max 50), exposing {{item.<field>}} and {{loop.index}}',
  "condition.if":
    '{ "condition": { "type": "group", "operator": "AND"|"OR", "conditions": [{ "type": "rule", "field": "trigger.body.score", "comparison": "EQUALS"|"NOT_EQUALS"|"GREATER_THAN"|"LESS_THAN"|"CONTAINS"|"EXISTS", "value": 10 }] } }'
};

export const GENERATOR_MAX_TOKENS = 900;

export const formatConnectorCatalogSummary = (connectors = []) => {
  if (!Array.isArray(connectors) || connectors.length === 0) {
    return "";
  }

  const lines = connectors
    .filter((c) => c && c.isActive !== false && c.slug)
    .map((c) => {
      const reqKeys = Array.isArray(c.inputFields)
        ? c.inputFields.filter((f) => f?.required && f?.key).map((f) => f.key)
        : [];
      const reqLabel = reqKeys.length > 0 ? ` req:[${reqKeys.join(",")}]` : "";
      return `  - ${c.slug} (${c.name})${reqLabel}`;
    });

  return lines.length > 0
    ? ["Active connectors (use via action.connector):", ...lines].join("\n")
    : "";
};

export const buildGeneratorSystemPrompt = (connectors = []) => {
  const catalogLines = getAllNodes().map((node) => {
    const hint = NODE_CONFIG_HINTS[node.type] ?? "{}";
    return `- ${node.type}: ${hint}`;
  });
  const connectorSection = formatConnectorCatalogSummary(connectors);

  return [
    "Convert the user request into ONE valid Orkiva workflow JSON object. Output JSON ONLY (no markdown/prose).",
    "",
    "Nodes (use ONLY these exact types):",
    ...catalogLines,
    ...(connectorSection ? ["", connectorSection] : []),
    "",
    'Shape: {"name":"...","description":"...","definition":{"schemaVersion":1,"name":"...","triggerNodeId":"t1","nodes":[{"id":"t1","type":"trigger.manual","name":"Start","config":{}}],"edges":[{"id":"e1","source":"t1","target":"a1"}]}}',
    "",
    "Rules:",
    "- schemaVersion=1; unique node ids; triggerNodeId must start with 'trigger.'.",
    "- condition.if edges MUST set sourceHandle ('true'|'false'); other nodes must NOT.",
    "- Valid DAG (no cycles). Never invent secrets or credential UUIDs.",
    "- Use {{trigger.body.field}}, {{steps.<nodeId>.<field>}}, and inside logic.loop use {{item.<field>}} / {{loop.index}}.",
    "- For repeating over fetched rows, chain: trigger -> action.http_request (or action.connector) -> logic.loop -> action."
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
  const wantsHttp = /\b(http|api|crm|fetch|sync|post|webhook call|sheet|rows)\b/.test(lower);
  const wantsLoop = /\b(for each|each person|each row|each item|every row|loop|rows)\b/.test(lower);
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

  if (wantsLoop) {
    pushAction("loop_1", "logic.loop", "Repeat for Each Item", {
      itemsPath: wantsHttp ? "steps.http_1.body" : "trigger.items",
      itemAlias: "item"
    });
  }

  if (wantsEmail) {
    pushAction("email_1", "action.send_email", "Send Email", {
      to: wantsLoop ? "{{item.email}}" : "team@example.com",
      subject: "Orkiva Workflow Notification",
      body: wantsLlm
        ? "{{steps.llm_1.text}}"
        : wantsLoop
          ? "Hello {{item.name}} (row #{{loop.index}})"
          : "Workflow triggered successfully."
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
  {
    organizationId,
    llmCaller = invokeLlmProvider,
    connectorLoader = () => listConnectors({ activeOnly: true })
  } = {}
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

  const activeConnectors =
    provider === "mock" ? [] : await connectorLoader().catch(() => []);
  const systemPrompt = buildGeneratorSystemPrompt(activeConnectors);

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
        maxTokens: GENERATOR_MAX_TOKENS,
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

// ===== Edit Existing Workflow with AI =====

const SECRET_CONFIG_KEYS = new Set([
  "secret",
  "password",
  "pass",
  "apikey",
  "token",
  "bearertoken",
  "authorization",
  "proxy-authorization",
  "cookie",
  "x-webhook-secret",
  "x-goog-api-key"
]);

export const stripSecretsFromDefinition = (value, depth = 0) => {
  if (depth > 12 || value === null || value === undefined) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => stripSecretsFromDefinition(item, depth + 1));
  }

  if (typeof value === "object") {
    const clean = {};
    for (const [key, val] of Object.entries(value)) {
      if (SECRET_CONFIG_KEYS.has(key.toLowerCase())) {
        clean[key] = "[REDACTED]";
      } else {
        clean[key] = stripSecretsFromDefinition(val, depth + 1);
      }
    }
    return clean;
  }

  return value;
};

export const editWorkflowInputSchema = z.object({
  instruction: z
    .string()
    .trim()
    .min(3, "Instruction must be at least 3 characters")
    .max(1000, "Instruction must be at most 1000 characters"),
  definition: z.record(z.string(), z.unknown()).optional(),
  provider: z.enum(["groq", "openai", "gemini", "mock"]).optional(),
  model: z.string().trim().min(1).max(100).optional(),
  credentialId: z.string().regex(UUID_PATTERN, "Invalid credential ID format").optional(),
  timeoutMs: z.number().int().min(500).max(30000).default(20000)
});

export const buildEditSystemPrompt = () => {
  const catalogLines = getAllNodes().map((node) => {
    const hint = NODE_CONFIG_HINTS[node.type] ?? "{}";
    return `- ${node.type} (${node.category}): ${node.description}. config: ${hint}`;
  });

  return [
    "You are Orkiva's workflow editor. Modify the provided Orkiva workflow definition according to the user's instruction.",
    "Return JSON ONLY. Do NOT include markdown fences, prose, explanations, or comments.",
    "",
    "Registered node types (use ONLY these exact types):",
    ...catalogLines,
    "",
    "Required JSON shape:",
    JSON.stringify({
      summary: "Concise 1-2 sentence summary of the edits made",
      definition: {
        schemaVersion: 1,
        name: "Workflow name",
        triggerNodeId: "trigger_1",
        nodes: [],
        edges: []
      }
    }),
    "",
    "Editing rules:",
    "- Preserve existing node IDs, labels (name), positions (position), and credentialId references unless the user explicitly asks to change or remove them.",
    "- Preserve '[REDACTED]' values on existing webhook secrets; NEVER invent plaintext secrets, API keys, or fake credential UUIDs.",
    "- schemaVersion MUST be 1, node IDs must be unique, and triggerNodeId must reference a trigger node.",
    "- Only condition.if edges may set sourceHandle ('true' or 'false'), and condition.if edges MUST set sourceHandle.",
    "- Graph must be a valid DAG with no cycles and no duplicate branch handles.",
    "- Reference earlier outputs using {{trigger.body.field}} or {{steps.<nodeId>.<field>}}."
  ].join("\n");
};

const buildMockEditedWorkflow = (baseDefinition, instruction) => {
  const nodes = Array.isArray(baseDefinition?.nodes) ? [...baseDefinition.nodes] : [];
  const edges = Array.isArray(baseDefinition?.edges) ? [...baseDefinition.edges] : [];
  const lastNode = nodes[nodes.length - 1];
  const newId = "ai_note_1";
  const uniqueId = nodes.some((n) => n.id === newId) ? `ai_note_${nodes.length + 1}` : newId;

  nodes.push({
    id: uniqueId,
    type: "action.log",
    name: "AI Edit Step",
    config: { message: instruction.slice(0, 120) },
    position: {
      x: (lastNode?.position?.x ?? 180) + 240,
      y: lastNode?.position?.y ?? 120
    }
  });

  if (lastNode) {
    const isCondition =
      lastNode.type === "condition" || lastNode.type === "condition.if";
    edges.push({
      id: `edge_${edges.length + 1}_${uniqueId}`,
      source: lastNode.id,
      target: uniqueId,
      ...(isCondition ? { sourceHandle: "true" } : {})
    });
  }

  return JSON.stringify({
    summary: `Added "${uniqueId}" (action.log) for instruction: ${instruction.slice(0, 80)}`,
    definition: {
      ...baseDefinition,
      schemaVersion: 1,
      nodes,
      edges
    }
  });
};

export const editWorkflowWithAi = async (
  rawInput,
  { currentDefinition, organizationId, llmCaller = invokeLlmProvider } = {}
) => {
  const parsed = editWorkflowInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new WorkflowGenerationError(
      400,
      "Invalid AI edit request",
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

  const baseDefinition = input.definition ?? currentDefinition;
  if (!baseDefinition || typeof baseDefinition !== "object" || Array.isArray(baseDefinition)) {
    throw new WorkflowGenerationError(400, "Current workflow definition is invalid");
  }

  const sanitizedCurrent = stripSecretsFromDefinition(baseDefinition);
  const systemPrompt = buildEditSystemPrompt();

  const callModel = async (userPrompt) => {
    if (provider === "mock") {
      return {
        provider: "mock",
        model,
        text: buildMockEditedWorkflow(sanitizedCurrent, input.instruction)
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
        maxTokens: 3000,
        timeoutMs: input.timeoutMs
      });
    } catch (error) {
      const msg = error?.message || "AI workflow edit failed";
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

  for (let attempt = 0; attempt <= MAX_REPAIR_ATTEMPTS; attempt++) {
    const userPrompt =
      attempt === 0
        ? [
            "Current workflow definition (secrets redacted):",
            JSON.stringify(sanitizedCurrent, null, 2),
            "",
            `Edit instruction: ${input.instruction}`,
            "",
            "Return ONLY the JSON object { \"summary\": ..., \"definition\": ... }."
          ].join("\n")
        : [
            "Current workflow definition (secrets redacted):",
            JSON.stringify(sanitizedCurrent, null, 2),
            "",
            `Edit instruction: ${input.instruction}`,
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
      continue;
    }

    const validation = validateGeneratedDraft({
      name:
        typeof candidate?.definition?.name === "string"
          ? candidate.definition.name
          : sanitizedCurrent.name,
      description:
        typeof candidate?.definition?.description === "string"
          ? candidate.definition.description
          : sanitizedCurrent.description,
      definition: candidate?.definition
    });

    if (validation.ok) {
      const summary =
        typeof candidate?.summary === "string" && candidate.summary.trim()
          ? candidate.summary.trim().slice(0, 500)
          : "Workflow updated based on your instruction.";

      return {
        definition: validation.draft.definition,
        summary,
        provider: response?.provider || provider,
        model: response?.model || model,
        repaired: attempt > 0,
        warnings: validation.warnings
      };
    }

    lastErrors = validation.errors;
  }

  throw new WorkflowGenerationError(
    422,
    "Edited workflow failed validation after repair attempt",
    lastErrors
  );
};
