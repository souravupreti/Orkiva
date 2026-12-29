const PLACEHOLDER_PATTERN = /\{\{\s*([^{}]+?)\s*\}\}/g;

const BLOCKED_KEYS = new Set(["__proto__", "prototype", "constructor"]);

const isPlainObject = (value) => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const lookupPath = (context, rawPath) => {
  if (typeof rawPath !== "string" || !rawPath.trim()) {
    throw new Error(`Invalid template path: ${rawPath}`);
  }

  const parts = rawPath.trim().split(".");

  for (const part of parts) {
    if (!part || BLOCKED_KEYS.has(part)) {
      throw new Error(`Unsafe template path: ${rawPath}`);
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
      return undefined;
    }

    current = current[part];
  }

  return current;
};

// Interpolates inline {{path.to.value}} placeholders in a string.
// Missing values resolve to empty string "". Unsafe paths throw an error.
export const interpolateTemplate = (template, context = {}) => {
  if (typeof template !== "string") {
    return template;
  }

  return template.replace(PLACEHOLDER_PATTERN, (_, rawPath) => {
    const value = lookupPath(context, rawPath);

    if (value === undefined || value === null) {
      return "";
    }

    if (typeof value === "object") {
      return JSON.stringify(value);
    }

    return String(value);
  });
};

// Recursively interpolates strings inside plain objects and arrays.
export const interpolateObject = (input, context = {}) => {
  if (typeof input === "string") {
    return interpolateTemplate(input, context);
  }

  if (Array.isArray(input)) {
    return input.map((item) => interpolateObject(item, context));
  }

  if (isPlainObject(input)) {
    const result = {};

    for (const [key, value] of Object.entries(input)) {
      if (BLOCKED_KEYS.has(key)) {
        throw new Error(`Unsafe object key: ${key}`);
      }

      result[key] = interpolateObject(value, context);
    }

    return result;
  }

  return input;
};
