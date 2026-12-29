
const nodeRegistry = new Map();

// Register a new node type
export function registerNode(nodeDefinition) {
  const { type, category, name, configSchema, execute } = nodeDefinition;

  if (!type || !category || !name || !configSchema || typeof execute !== "function") {
    throw new Error("Invalid node definition");
  }

  if (nodeRegistry.has(type)) {
    throw new Error(`Node type already registered: ${type}`);
  }

  nodeRegistry.set(type, nodeDefinition);
}

// Get a registered node
export function getNode(type) {
  return nodeRegistry.get(type);
}

// Check whether a node exists
export function hasNode(type) {
  return nodeRegistry.has(type);
}

// Get all registered nodes
export function getAllNodes() {
  return Array.from(nodeRegistry.values()).map(
    ({ type, category, name, description }) => ({
      type,
      category,
      name,
      description
    })
  );
}
