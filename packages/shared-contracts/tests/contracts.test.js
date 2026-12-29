import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  workflowSchema,
  getExecutionOrder,
  conditionGroupSchemaRoot
} from "../index.js";

const validWorkflow = {
  schemaVersion: 1,
  name: "Daily Alert",
  triggerNodeId: "trigger_1",
  nodes: [
    { id: "trigger_1", type: "trigger.manual", name: "Manual", config: {} },
    { id: "action_1", type: "action.log", name: "Log", config: { message: "hi" } }
  ],
  edges: [{ id: "edge_1", source: "trigger_1", target: "action_1" }]
};

describe("workflowSchema", () => {
  it("accepts a valid workflow with dotted node types", () => {
    assert.equal(workflowSchema.safeParse(validWorkflow).success, true);
  });

  it("accepts optional finite node position coordinates and rejects invalid positions", () => {
    const withPos = {
      ...validWorkflow,
      nodes: [
        { ...validWorkflow.nodes[0], position: { x: 120.5, y: 240 } },
        validWorkflow.nodes[1]
      ]
    };
    assert.equal(workflowSchema.safeParse(withPos).success, true);

    const badPos = {
      ...validWorkflow,
      nodes: [
        { ...validWorkflow.nodes[0], position: { x: Number.NaN, y: 240 } },
        validWorkflow.nodes[1]
      ]
    };
    assert.equal(workflowSchema.safeParse(badPos).success, false);

    const missingY = {
      ...validWorkflow,
      nodes: [
        { ...validWorkflow.nodes[0], position: { x: 100 } },
        validWorkflow.nodes[1]
      ]
    };
    assert.equal(workflowSchema.safeParse(missingY).success, false);
  });

  it("rejects invalid node type categories", () => {
    const res = workflowSchema.safeParse({
      ...validWorkflow,
      nodes: [
        ...validWorkflow.nodes,
        { id: "bad_1", type: "unknown", name: "Bad", config: {} }
      ]
    });
    assert.equal(res.success, false);
  });

  it("rejects duplicate node IDs", () => {
    const res = workflowSchema.safeParse({
      ...validWorkflow,
      nodes: [
        ...validWorkflow.nodes,
        { id: "trigger_1", type: "action.log", name: "Dup", config: {} }
      ]
    });
    assert.equal(res.success, false);
  });

  it("rejects invalid triggerNodeId and missing edge targets", () => {
    assert.equal(
      workflowSchema.safeParse({ ...validWorkflow, triggerNodeId: "action_1" })
        .success,
      false
    );
    assert.equal(
      workflowSchema.safeParse({
        ...validWorkflow,
        edges: [{ id: "e1", source: "trigger_1", target: "missing" }]
      }).success,
      false
    );
  });

  it("rejects whitespace-only names and empty edge IDs", () => {
    assert.equal(
      workflowSchema.safeParse({
        ...validWorkflow,
        nodes: [{ ...validWorkflow.nodes[0], name: "   " }, validWorkflow.nodes[1]]
      }).success,
      false
    );
    assert.equal(
      workflowSchema.safeParse({
        ...validWorkflow,
        edges: [{ id: "", source: "trigger_1", target: "action_1" }]
      }).success,
      false
    );
  });
});

describe("getExecutionOrder (DAG)", () => {
  it("returns topological order for linear and diamond graphs", () => {
    const diamond = {
      nodes: [
        { id: "A" },
        { id: "B" },
        { id: "C" },
        { id: "D" }
      ],
      edges: [
        { source: "A", target: "B" },
        { source: "A", target: "C" },
        { source: "B", target: "D" },
        { source: "C", target: "D" }
      ]
    };
    const { success, executionOrder } = getExecutionOrder(diamond);
    assert.equal(success, true);
    assert.equal(executionOrder[0], "A");
    assert.equal(executionOrder[3], "D");
  });

  it("detects cycles and self-loops", () => {
    assert.throws(
      () =>
        getExecutionOrder({
          nodes: [{ id: "A" }, { id: "B" }],
          edges: [
            { source: "A", target: "B" },
            { source: "B", target: "A" }
          ]
        }),
      /Cycle detected/
    );
    assert.throws(
      () =>
        getExecutionOrder({
          nodes: [{ id: "A" }],
          edges: [{ source: "A", target: "A" }]
        }),
      /Cycle detected/
    );
  });

  it("throws a clear error when edge references a missing node", () => {
    assert.throws(
      () =>
        getExecutionOrder({
          nodes: [{ id: "A" }],
          edges: [{ source: "A", target: "MISSING" }]
        }),
      /does not exist/
    );
  });
});

describe("conditionGroupSchemaRoot", () => {
  it("accepts nested AND/OR groups and explicit null value", () => {
    const nested = {
      type: "group",
      operator: "AND",
      conditions: [
        {
          type: "rule",
          field: "trigger.email",
          comparison: "EQUALS",
          value: null
        },
        {
          type: "group",
          operator: "OR",
          conditions: [
            { type: "rule", field: "trigger.x", comparison: "EXISTS" }
          ]
        }
      ]
    };
    assert.equal(conditionGroupSchemaRoot.safeParse(nested).success, true);
  });

  it("rejects empty groups, invalid operators, undefined value, and unsafe paths", () => {
    assert.equal(
      conditionGroupSchemaRoot.safeParse({
        type: "group",
        operator: "AND",
        conditions: []
      }).success,
      false
    );
    assert.equal(
      conditionGroupSchemaRoot.safeParse({
        type: "group",
        operator: "XOR",
        conditions: [{ type: "rule", field: "a", comparison: "EXISTS" }]
      }).success,
      false
    );
    assert.equal(
      conditionGroupSchemaRoot.safeParse({
        type: "rule",
        field: "trigger.city",
        comparison: "EQUALS",
        value: undefined
      }).success,
      false
    );
    assert.equal(
      conditionGroupSchemaRoot.safeParse({
        type: "rule",
        field: "trigger.__proto__",
        comparison: "EXISTS"
      }).success,
      false
    );
  });
});
