
const RESERVED_NODE_IDS = new Set([
  "input",
  "trigger",
  "__proto__",
  "prototype",
  "constructor"
]);

export const createExecutionContext = (input = {}) => {
  return {
    input,
    trigger: input
  };
};

export const saveNodeOutput = (context, nodeId, output) => {
  if (!nodeId || typeof nodeId !== "string" || !nodeId.trim()) {
    throw new Error("Invalid node ID");
  }

  if (RESERVED_NODE_IDS.has(nodeId)) {
    throw new Error(`Reserved node ID is not allowed: ${nodeId}`);
  }

  context[nodeId] = output;

  return context;
};
