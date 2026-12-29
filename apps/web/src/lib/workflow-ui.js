export const FRIENDLY_NODE_META = {
  "trigger.manual": {
    label: "Start manually",
    category: "Start",
    summary: "Run this workflow with a button click"
  },
  "trigger.webhook": {
    label: "When a request arrives",
    category: "Start",
    summary: "Starts when another app sends data"
  },
  "trigger.schedule": {
    label: "On a schedule",
    category: "Start",
    summary: "Runs automatically on a timer"
  },
  "action.llm": {
    label: "AI Assistant",
    category: "Action",
    summary: "Summarize, classify, or draft text with AI"
  },
  "action.send_email": {
    label: "Send Email",
    category: "Action",
    summary: "Send an email message"
  },
  "action.http_request": {
    label: "Call Another App",
    category: "Action",
    summary: "Send or fetch data from a web URL"
  },
  "action.connector": {
    label: "Connected App",
    category: "Action",
    summary: "Run an admin-configured app integration"
  },
  "action.log": {
    label: "Save a Note",
    category: "Action",
    summary: "Record a message in the run history"
  },
  "condition.if": {
    label: "If / Else Rule",
    category: "Logic",
    summary: "Choose a path based on a condition"
  },
  "logic.merge": {
    label: "Combine Paths",
    category: "Logic",
    summary: "Wait for parallel steps and join results"
  },
  "logic.loop": {
    label: "Repeat for Each Item",
    category: "Logic",
    summary: "Run following steps once per item in a list"
  }
};

export const getFriendlyNodeMeta = (nodeType, fallbackName = "") => {
  const known = FRIENDLY_NODE_META[nodeType];
  if (known) {
    return known;
  }

  const category = nodeType?.startsWith("trigger")
    ? "Start"
    : nodeType?.startsWith("condition") || nodeType?.startsWith("logic")
      ? "Logic"
      : "Action";

  return {
    label: fallbackName || nodeType || "Step",
    category,
    summary: "Custom workflow step"
  };
};

export const formatFriendlyCanvasLabel = ({
  name,
  nodeType,
  isTrigger,
  uiMode
}) => {
  if (uiMode === "developer") {
    return `${name} (${nodeType})${isTrigger ? " [TRIGGER]" : ""}`;
  }

  const meta = getFriendlyNodeMeta(nodeType, name);
  const displayName = name?.trim() || meta.label;
  return isTrigger ? `Start · ${displayName}` : displayName;
};

export const getFriendlyStatusLabel = (status) => {
  switch (status) {
    case "COMPLETED":
    case "SUCCESS":
      return "Completed";
    case "RUNNING":
      return "Running";
    case "PENDING":
      return "Waiting";
    case "SKIPPED":
      return "Skipped";
    case "FAILED":
      return "Failed";
    case "CANCELLED":
      return "Cancelled";
    default:
      return status || "Unknown";
  }
};

export const getFriendlyStepSentence = (entry) => {
  const status = entry?.status;
  const type = entry?.nodeType;
  const output = entry?.output || {};
  const meta = getFriendlyNodeMeta(type, entry?.nodeId);

  if (status === "SKIPPED") {
    return `${meta.label} was not needed`;
  }
  if (status === "FAILED") {
    return `${meta.label} could not finish`;
  }
  if (status === "CANCELLED") {
    return `${meta.label} was cancelled`;
  }
  if (status === "RUNNING") {
    return `${meta.label} is running...`;
  }
  if (status === "PENDING") {
    return `Waiting for ${meta.label}`;
  }

  // Completed / Success
  switch (type) {
    case "trigger.manual":
      return "Workflow started manually";
    case "trigger.webhook":
      return "Received incoming request";
    case "trigger.schedule":
      return "Started automatically on schedule";
    case "action.llm":
      return output.text
        ? `AI finished: "${String(output.text).replace(/\s+/g, " ").trim().slice(0, 90)}${String(output.text).length > 90 ? "…" : ""}"`
        : "AI assistant processed the message";
    case "action.send_email":
      return output.to
        ? `Email sent to ${output.to}${output.provider === "mock" ? " (test mode)" : ""}`
        : "Email sent";
    case "action.http_request":
      return output.status
        ? `Called external app (status ${output.status})`
        : "Called external app";
    case "action.log":
      return output.message
        ? `Saved note: "${String(output.message).slice(0, 80)}"`
        : "Saved a note";
    case "condition.if":
      return `Checked rule → took the ${output.result ? "Yes" : "No"} path`;
    case "logic.merge":
      return `Combined results from ${output.count ?? 0} step${output.count === 1 ? "" : "s"}`;
    case "logic.loop":
      return `Repeated steps for ${output.completedCount ?? 0} of ${output.itemsCount ?? 0} item${output.itemsCount === 1 ? "" : "s"}`;
    default:
      return `${meta.label} completed`;
  }
};

const BLOCKED_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);
const PLACEHOLDER_REGEX = /\{\{\s*([^{}]+?)\s*\}\}/g;

const toFriendlyFieldLabel = (key) => {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : key;
};

const collectTemplateStrings = (value, out = []) => {
  if (typeof value === "string") {
    out.push(value);
  } else if (Array.isArray(value)) {
    value.forEach((item) => collectTemplateStrings(item, out));
  } else if (value && typeof value === "object") {
    Object.values(value).forEach((val) => collectTemplateStrings(val, out));
  }
  return out;
};

export const extractTriggerInputFields = (nodes = []) => {
  const found = new Map();

  for (const node of nodes) {
    const config = node?.data?.config ?? node?.config ?? {};
    const strings = collectTemplateStrings(config);

    for (const str of strings) {
      let match;
      PLACEHOLDER_REGEX.lastIndex = 0;
      while ((match = PLACEHOLDER_REGEX.exec(str)) !== null) {
        const rawPath = match[1].trim();
        if (!rawPath.startsWith("trigger.")) continue;

        const parts = rawPath.split(".");
        if (parts.some((p) => !p || BLOCKED_SEGMENTS.has(p))) continue;

        const isBody = parts[1] === "body" && parts.length >= 3;
        const leafParts = isBody ? parts.slice(2) : parts.slice(1);
        if (leafParts.length === 0) continue;

        const normalizedPath = isBody
          ? `trigger.body.${leafParts.join(".")}`
          : `trigger.${leafParts.join(".")}`;

        if (!found.has(normalizedPath)) {
          const leafKey = leafParts[leafParts.length - 1];
          found.set(normalizedPath, {
            path: normalizedPath,
            parts: isBody ? ["body", ...leafParts] : leafParts,
            label: toFriendlyFieldLabel(leafKey)
          });
        }
      }
    }
  }

  return Array.from(found.values());
};

export const buildPayloadFromFields = (fields = [], values = {}) => {
  const payload = {};

  for (const field of fields) {
    const rawVal = values[field.path] ?? "";
    if (rawVal === "") continue;

    let cursor = payload;
    for (let i = 0; i < field.parts.length - 1; i++) {
      const part = field.parts[i];
      if (!cursor[part] || typeof cursor[part] !== "object") {
        cursor[part] = {};
      }
      cursor = cursor[part];
    }
    cursor[field.parts[field.parts.length - 1]] = rawVal;
  }

  return payload;
};

export const buildVariableChips = (nodes = [], currentNodeId = null) => {
  const chips = [
    { label: "Customer", token: "{{trigger.customer}}" },
    { label: "Name", token: "{{trigger.body.name}}" },
    { label: "Email", token: "{{trigger.body.email}}" },
    { label: "Message", token: "{{trigger.body.message}}" }
  ];

  for (const node of nodes) {
    if (node.id === currentNodeId) continue;
    const nodeType = node.data?.nodeType;
    const nodeName = node.data?.name || getFriendlyNodeMeta(nodeType).label;

    if (nodeType === "action.llm") {
      chips.push({
        label: `${nodeName} Output`,
        token: `{{steps.${node.id}.text}}`
      });
    } else if (nodeType === "action.http_request") {
      chips.push({
        label: `${nodeName} Response`,
        token: `{{steps.${node.id}.body}}`
      });
    } else if (nodeType === "logic.merge") {
      chips.push({
        label: `${nodeName} Result`,
        token: `{{steps.${node.id}.merged}}`
      });
    } else if (nodeType === "logic.loop") {
      const alias = node.data?.config?.itemAlias || "item";
      chips.push({ label: `Current ${alias}`, token: `{{${alias}.email}}` });
      chips.push({ label: "Loop Index", token: "{{loop.index}}" });
    }
  }

  return chips;
};

// ===== Admin Connector Registry UI Helpers (Phase 2) =====

export const slugifyConnectorName = (name = "") =>
  String(name)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);

export const objectToKvRows = (obj) => {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return [];
  }
  return Object.entries(obj).map(([key, value]) => ({
    key,
    value: value === undefined || value === null ? "" : String(value)
  }));
};

export const kvRowsToObject = (rows = []) => {
  const result = {};
  for (const row of rows) {
    const key = String(row?.key ?? "").trim();
    if (!key) continue;
    result[key] = String(row?.value ?? "");
  }
  return result;
};

export const buildConnectorPayload = (form) => {
  const slug = String(form.slug ?? "").trim() || slugifyConnectorName(form.name);
  const name = String(form.name ?? "").trim();
  const description = String(form.description ?? "").trim();

  const inputFields = (form.inputFields || [])
    .filter((f) => String(f?.key ?? "").trim() || String(f?.label ?? "").trim())
    .map((f) => {
      const field = {
        key: String(f.key ?? "").trim(),
        label: String(f.label ?? "").trim(),
        type: f.type || "string",
        required: Boolean(f.required)
      };
      if (f.defaultValue !== "" && f.defaultValue !== undefined) {
        field.defaultValue =
          field.type === "number" && !Number.isNaN(Number(f.defaultValue))
            ? Number(f.defaultValue)
            : field.type === "boolean"
              ? f.defaultValue === true || f.defaultValue === "true"
              : f.defaultValue;
      }
      if (String(f.placeholder ?? "").trim()) {
        field.placeholder = String(f.placeholder).trim();
      }
      return field;
    });

  const requestTemplate = {
    method: form.method || "GET",
    url: String(form.url ?? "").trim(),
    headers: kvRowsToObject(form.headers),
    query: kvRowsToObject(form.query)
  };

  const rawBody = String(form.bodyTemplate ?? "").trim();
  if (rawBody) {
    try {
      requestTemplate.bodyTemplate = JSON.parse(rawBody);
    } catch {
      throw new Error("Body template must be valid JSON (or leave blank).");
    }
  }

  return {
    slug,
    name,
    description,
    category: form.category || "action",
    authType: form.authType || "none",
    isActive: Boolean(form.isActive),
    inputFields,
    requestTemplate,
    responseTransform: form.responseTransform || "json"
  };
};
