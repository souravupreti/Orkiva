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

const findUpstreamNodes = (nodes = [], edges = [], targetNodeId) => {
  if (!targetNodeId || !Array.isArray(edges) || edges.length === 0) {
    return [];
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const incoming = new Map();
  for (const edge of edges) {
    if (!incoming.has(edge.target)) incoming.set(edge.target, []);
    incoming.get(edge.target).push(edge.source);
  }

  const visited = new Set();
  const stack = [...(incoming.get(targetNodeId) || [])];
  const upstream = [];

  while (stack.length > 0) {
    const id = stack.pop();
    if (visited.has(id) || id === targetNodeId) continue;
    visited.add(id);
    const node = byId.get(id);
    if (node) upstream.push(node);
    for (const parentId of incoming.get(id) || []) {
      if (!visited.has(parentId)) stack.push(parentId);
    }
  }

  return upstream;
};

const collectReferencedItemFields = (nodes = [], alias = "item") => {
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const itemPathRegex = new RegExp(`\\b${escaped}\\.([a-zA-Z_][a-zA-Z0-9_]*)`, "g");
  const found = new Set();

  for (const node of nodes) {
    const strings = collectTemplateStrings(node?.data?.config ?? node?.config ?? {});
    for (const str of strings) {
      let match;
      itemPathRegex.lastIndex = 0;
      while ((match = itemPathRegex.exec(str)) !== null) {
        if (!BLOCKED_SEGMENTS.has(match[1])) {
          found.add(match[1]);
        }
      }
    }
  }

  return Array.from(found);
};

const extractConnectorItemFields = (loopNode, nodes, connectors) => {
  const itemsPath = String(loopNode?.data?.config?.itemsPath || "");
  const alias = loopNode?.data?.config?.itemAlias || "item";
  const referenced = collectReferencedItemFields(nodes, alias);

  // Try matching steps.<nodeId>.* or <nodeId>.*
  const match = itemsPath.match(/^(?:steps\.)?([a-zA-Z0-9_-]+)\./);
  const sourceNode = match ? nodes.find((n) => n.id === match[1]) : null;
  const slug = sourceNode?.data?.config?.slug || "";
  const blueprint = slug ? connectors.find((c) => c.slug === slug) : null;

  if (referenced.length > 0 && (slug === "google-sheets-get-rows" || blueprint?.responseTransform === "sheets_matrix_to_objects")) {
    return referenced;
  }

  if (
    slug === "google-sheets-get-rows" ||
    blueprint?.responseTransform === "sheets_matrix_to_objects"
  ) {
    return ["name", "email", "company", "role", "shareLink"];
  }

  return referenced.length > 0 ? referenced : ["name", "email"];
};

export const buildVariableChips = (
  nodes = [],
  currentNodeId = null,
  edges = [],
  connectors = []
) => {
  const currentNode = nodes.find((n) => n.id === currentNodeId) || null;
  const currentType = currentNode?.data?.nodeType;
  const upstreamNodes = findUpstreamNodes(nodes, edges, currentNodeId);
  const upstreamLoop = upstreamNodes.find((n) => n.data?.nodeType === "logic.loop") || null;

  // Inside logic.loop itself: show ONLY real upstream list sources (no generic static chips)
  if (currentType === "logic.loop") {
    const sourceChips = [];
    const pool = upstreamNodes.length > 0 ? upstreamNodes : nodes.filter((n) => n.id !== currentNodeId);
    for (const node of pool) {
      const nt = node.data?.nodeType;
      const nn = node.data?.name || getFriendlyNodeMeta(nt).label;
      if (nt === "action.connector") {
        sourceChips.push({
          label: `${nn} Rows`,
          token: `{{steps.${node.id}.body}}`
        });
      } else if (nt === "action.http_request") {
        sourceChips.push({
          label: `${nn} Response`,
          token: `{{steps.${node.id}.body}}`
        });
      } else if (nt === "logic.merge") {
        sourceChips.push({
          label: `${nn} Result`,
          token: `{{steps.${node.id}.merged}}`
        });
      }
    }
    if (sourceChips.length === 0) {
      sourceChips.push({ label: "Trigger Items", token: "{{trigger.items}}" });
    }
    return sourceChips;
  }

  // Downstream of a logic.loop (e.g., action.send_email inside loop):
  // Replace generic static chips with schema-aware {{<alias>.<field>}} & {{loop.index}} chips
  if (upstreamLoop) {
    const alias = upstreamLoop.data?.config?.itemAlias || "item";
    const fields = extractConnectorItemFields(upstreamLoop, nodes, connectors);
    const loopChips = fields.map((field) => ({
      label: `${alias}.${field}`,
      token: `{{${alias}.${field}}}`
    }));
    loopChips.push({ label: "loop.index", token: "{{loop.index}}" });

    for (const node of upstreamNodes) {
      if (node.id === upstreamLoop.id) continue;
      if (node.data?.nodeType === "action.llm") {
        const nn = node.data?.name || "AI";
        loopChips.push({
          label: `${nn} Output`,
          token: `{{steps.${node.id}.text}}`
        });
      }
    }
    return loopChips;
  }

  // Connected App without an upstream loop: show only relevant upstream step outputs
  // and avoid stale webhook trigger chips on schedule-triggered flows.
  if (currentType === "action.connector" && upstreamNodes.length > 0) {
    const connChips = [];
    const hasScheduleTrigger = upstreamNodes.some(
      (n) => n.data?.nodeType === "trigger.schedule"
    );
    const hasWebhookTrigger = upstreamNodes.some(
      (n) => n.data?.nodeType === "trigger.webhook"
    );

    if (hasWebhookTrigger || !hasScheduleTrigger) {
      connChips.push(
        { label: "Name", token: "{{trigger.body.name}}" },
        { label: "Email", token: "{{trigger.body.email}}" },
        { label: "Message", token: "{{trigger.body.message}}" }
      );
    }

    for (const node of upstreamNodes) {
      const nodeType = node.data?.nodeType;
      const nodeName = node.data?.name || getFriendlyNodeMeta(nodeType).label;
      if (nodeType === "action.llm") {
        connChips.push({
          label: `${nodeName} Output`,
          token: `{{steps.${node.id}.text}}`
        });
      } else if (nodeType === "action.http_request" || nodeType === "action.connector") {
        connChips.push({
          label: `${nodeName} Response`,
          token: `{{steps.${node.id}.body}}`
        });
      } else if (nodeType === "logic.merge") {
        connChips.push({
          label: `${nodeName} Result`,
          token: `{{steps.${node.id}.merged}}`
        });
      }
    }
    return connChips;
  }

  // Default (non-loop) workflow chips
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
    } else if (nodeType === "action.http_request" || nodeType === "action.connector") {
      chips.push({
        label: `${nodeName} Response`,
        token: `{{steps.${node.id}.body}}`
      });
    } else if (nodeType === "logic.merge") {
      chips.push({
        label: `${nodeName} Result`,
        token: `{{steps.${node.id}.merged}}`
      });
    }
  }

  return chips;
};

// ===== Left-to-Right Auto Layout (React Flow Canvas) =====

export const computeLeftToRightLayout = (
  nodes = [],
  edges = [],
  triggerNodeId = ""
) => {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return [];
  }

  const COLUMN_GAP = 280;
  const ROW_GAP = 140;
  const START_X = 80;
  const START_Y = 100;

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const outgoing = new Map(nodes.map((n) => [n.id, []]));
  const indegree = new Map(nodes.map((n) => [n.id, 0]));

  for (const edge of edges) {
    if (byId.has(edge.source) && byId.has(edge.target)) {
      outgoing.get(edge.source).push(edge.target);
      indegree.set(edge.target, (indegree.get(edge.target) || 0) + 1);
    }
  }

  // Assign longest-path column depth starting from trigger (or 0-indegree roots)
  const depth = new Map();
  const queue = [];
  if (triggerNodeId && byId.has(triggerNodeId)) {
    depth.set(triggerNodeId, 0);
    queue.push(triggerNodeId);
  }
  for (const node of nodes) {
    if ((indegree.get(node.id) || 0) === 0 && !depth.has(node.id)) {
      depth.set(node.id, 0);
      queue.push(node.id);
    }
  }

  // Bounded BFS so even an accidentally cyclic canvas never hangs
  let guard = 0;
  const maxVisits = nodes.length * nodes.length + nodes.length + 10;
  while (queue.length > 0 && guard < maxVisits) {
    guard++;
    const currentId = queue.shift();
    const curDepth = depth.get(currentId) || 0;
    for (const targetId of outgoing.get(currentId) || []) {
      const nextDepth = curDepth + 1;
      if (!depth.has(targetId) || nextDepth > depth.get(targetId)) {
        depth.set(targetId, Math.min(nextDepth, nodes.length));
        queue.push(targetId);
      }
    }
  }

  // Place any unreached nodes neatly in a trailing column
  const maxReached = depth.size > 0 ? Math.max(...depth.values()) : 0;
  for (const node of nodes) {
    if (!depth.has(node.id)) {
      depth.set(node.id, maxReached + 1);
    }
  }

  const columns = new Map();
  for (const node of nodes) {
    const col = depth.get(node.id) || 0;
    if (!columns.has(col)) columns.set(col, []);
    columns.get(col).push(node);
  }

  const tallestCount = Math.max(
    1,
    ...Array.from(columns.values()).map((colNodes) => colNodes.length)
  );
  const positions = new Map();

  for (const [col, colNodes] of columns.entries()) {
    const offsetY = ((tallestCount - colNodes.length) * ROW_GAP) / 2;
    colNodes.forEach((node, row) => {
      positions.set(node.id, {
        x: Math.round(START_X + col * COLUMN_GAP),
        y: Math.round(START_Y + offsetY + row * ROW_GAP)
      });
    });
  }

  return nodes.map((node) => ({
    ...node,
    position: positions.get(node.id) || node.position
  }));
};

// ===== Grouped Execution Timeline (collapses repeated loop steps) =====

export const groupTimelineEntries = (entries = []) => {
  if (!Array.isArray(entries) || entries.length === 0) {
    return [];
  }

  const result = [];
  let i = 0;

  while (i < entries.length) {
    const current = entries[i];
    if (current.status === "SKIPPED") {
      result.push({ kind: "single", key: current.key, entry: current });
      i++;
      continue;
    }

    // Group consecutive runs of the same nodeId (e.g. loop child iterations)
    let j = i + 1;
    while (
      j < entries.length &&
      entries[j].nodeId === current.nodeId &&
      entries[j].status !== "SKIPPED"
    ) {
      j++;
    }

    const run = entries.slice(i, j);
    if (run.length > 1) {
      const completedCount = run.filter(
        (e) => e.status === "COMPLETED" || e.status === "SUCCESS"
      ).length;
      const failedCount = run.filter((e) => e.status === "FAILED").length;
      const totalDurationMs = run.reduce(
        (sum, e) => sum + (typeof e.durationMs === "number" ? e.durationMs : 0),
        0
      );
      const status =
        failedCount > 0
          ? "FAILED"
          : run.some((e) => e.status === "RUNNING")
            ? "RUNNING"
            : completedCount === run.length
              ? "COMPLETED"
              : run[0].status;

      result.push({
        kind: "group",
        key: `group-${current.nodeId}-${i}`,
        nodeId: current.nodeId,
        nodeType: current.nodeType,
        count: run.length,
        completedCount,
        failedCount,
        status,
        totalDurationMs,
        items: run
      });
    } else {
      result.push({ kind: "single", key: current.key, entry: current });
    }

    i = j;
  }

  return result;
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
  const contentTypeHeader = Object.entries(requestTemplate.headers).find(
    ([k]) => k.toLowerCase() === "content-type"
  );
  const explicitEncoding = form.bodyEncoding;
  const bodyEncoding =
    explicitEncoding === "form_urlencoded" ||
    (!explicitEncoding &&
      contentTypeHeader &&
      String(contentTypeHeader[1]).toLowerCase().includes("application/x-www-form-urlencoded"))
      ? "form_urlencoded"
      : "json";

  if (bodyEncoding === "form_urlencoded") {
    requestTemplate.bodyEncoding = "form_urlencoded";
    if (!contentTypeHeader) {
      requestTemplate.headers["Content-Type"] = "application/x-www-form-urlencoded";
    }
  } else {
    requestTemplate.bodyEncoding = "json";
  }

  if (rawBody) {
    if (bodyEncoding === "form_urlencoded") {
      if (rawBody.startsWith("{") || rawBody.startsWith("[")) {
        try {
          requestTemplate.bodyTemplate = JSON.parse(rawBody);
        } catch {
          throw new Error(
            "JSON body template is invalid. Use valid JSON or key=value&... format."
          );
        }
      } else {
        // Safely store URL-encoded key=value&... string as-is without failing JSON.parse
        requestTemplate.bodyTemplate = rawBody;
      }
    } else {
      try {
        requestTemplate.bodyTemplate = JSON.parse(rawBody);
      } catch {
        throw new Error("Body template must be valid JSON (or leave blank).");
      }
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
