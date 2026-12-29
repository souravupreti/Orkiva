
import { getValueByPath } from "./data-mapper.js";

const isSafePath = (path) => {
  if (typeof path !== "string" || !path.trim()) {
    throw new Error("Condition field must be a valid path");
  }

  const blockedKeys = ["__proto__", "prototype", "constructor"];
  const parts = path.split(".");

  if (parts.some((part) => !part || blockedKeys.includes(part))) {
    throw new Error("Unsafe condition field path");
  }

  return parts;
};

const hasValueByPath = (context, path) => {
  const parts = isSafePath(path);
  let current = context;

  for (const part of parts) {
    if (
      current === null ||
      typeof current !== "object" ||
      !Object.hasOwn(current, part)
    ) {
      return false;
    }

    current = current[part];
  }

  return true;
};

export const evaluateCondition = (condition, context) => {
  if (!condition || typeof condition !== "object") {
    throw new Error("Invalid condition");
  }

  const { field, operator, value } = condition;

  isSafePath(field);

  if (operator === "EXISTS") {
    return hasValueByPath(context, field);
  }

  const actualValue = getValueByPath(context, field);

  const assertComparable = (op, left, right) => {
    const bothNumbers =
      typeof left === "number" &&
      Number.isFinite(left) &&
      typeof right === "number" &&
      Number.isFinite(right);
    const bothStrings = typeof left === "string" && typeof right === "string";

    if (!bothNumbers && !bothStrings) {
      throw new Error(`${op} requires two numbers or two strings`);
    }
  };

  switch (operator) {
    case "EQUALS":
      return actualValue === value;

    case "NOT_EQUALS":
      return actualValue !== value;

    case "GREATER_THAN":
      assertComparable(operator, actualValue, value);
      return actualValue > value;

    case "LESS_THAN":
      assertComparable(operator, actualValue, value);
      return actualValue < value;

    case "GREATER_THAN_OR_EQUAL":
      assertComparable(operator, actualValue, value);
      return actualValue >= value;

    case "LESS_THAN_OR_EQUAL":
      assertComparable(operator, actualValue, value);
      return actualValue <= value;

    case "CONTAINS":
      if (typeof actualValue === "string" && typeof value === "string") {
        return actualValue.includes(value);
      }

      if (Array.isArray(actualValue)) {
        return actualValue.includes(value);
      }

      throw new Error("CONTAINS requires a string or array");

    default:
      throw new Error(`Unsupported condition operator: ${operator}`);
  }
};
