
const EXPRESSION_PATTERN = /^\{\{\s*([^{}]+?)\s*\}\}$/;

const BLOCKED_KEYS = new Set([
  "__proto__",
  "prototype",
  "constructor"
]);

// Get a value from execution context using a path
export function getValueByPath(context, path) {
  if (typeof path !== "string" || !path.trim()) {
    throw new Error(`Invalid data path: ${path}`);
  }

  const parts = path.split(".");

  for (const part of parts) {
    if (!part || BLOCKED_KEYS.has(part)) {
      throw new Error(`Invalid data path: ${path}`);
    }
  }

  // Support {{steps.nodeId.field}} alias alongside flat {{nodeId.field}}
  const effectiveParts =
    parts[0] === "steps" &&
    parts.length > 1 &&
    context !== null &&
    typeof context === "object" &&
    !Object.hasOwn(context, "steps")
      ? parts.slice(1)
      : parts;

  let current = context;

  for (const part of effectiveParts) {
    if (
      current === null ||
      typeof current !== "object" ||
      !Object.hasOwn(current, part)
    ) {
      throw new Error(`Data not found: ${path}`);
    }

    current = current[part];
  }

  return current;
}

// Resolve dynamic values inside an input object
export function resolveData(input, context) {
  // Handle strings
  if (typeof input === "string") {
    const match = input.match(EXPRESSION_PATTERN);

    if (!match) {
      return input;
    }

    const path = match[1].trim();

    return getValueByPath(context, path);
  }

  // Handle arrays
  if (Array.isArray(input)) {
    return input.map(item => resolveData(item, context));
  }

  // Handle objects
  if (input !== null && typeof input === "object") {
    const result = {};

    for (const [key, value] of Object.entries(input)) {
      if (BLOCKED_KEYS.has(key)) {
        throw new Error(`Invalid data key: ${key}`);
      }

      result[key] = resolveData(value, context);
    }

    return result;
  }

  // Numbers, booleans and null remain unchanged
  return input;
}
