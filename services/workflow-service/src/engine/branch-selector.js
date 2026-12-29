
export const getNextEdges = (workflow, nodeId, conditionResult) => {
  if (typeof conditionResult !== "boolean") {
    throw new Error("Condition result must be a boolean");
  }

  const branch = conditionResult ? "true" : "false";

  return workflow.edges.filter(
    (edge) =>
      edge.source === nodeId &&
      edge.sourceHandle === branch
  );
};
