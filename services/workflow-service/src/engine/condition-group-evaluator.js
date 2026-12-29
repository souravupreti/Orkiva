
import { evaluateCondition } from "./condition-evaluator.js";
import { conditionGroupSchemaRoot } from "@orkiva/shared-contracts";

export const evaluateConditionGroup = (condition, context) => {
  const validatedCondition = conditionGroupSchemaRoot.parse(condition);

  const evaluate = (currentCondition) => {
    // Individual condition
    if (currentCondition.type === "rule") {
      return evaluateCondition(
        {
          field: currentCondition.field,
          operator: currentCondition.comparison,
          value: currentCondition.value
        },
        context
      );
    }

    // AND group
    if (currentCondition.operator === "AND") {
      return currentCondition.conditions.every(evaluate);
    }

    // OR group
    return currentCondition.conditions.some(evaluate);
  };

  return evaluate(validatedCondition);
};
