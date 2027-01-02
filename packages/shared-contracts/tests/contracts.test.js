import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  workflowSchema,
  getExecutionOrder,
  conditionGroupSchemaRoot,
  loopNodeConfigSchema,
  connectorBlueprintSchema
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

describe("loopNodeConfigSchema (logic.loop)", () => {
  it("accepts valid itemsPath and defaults itemAlias to 'item'", () => {
    const parsed = loopNodeConfigSchema.parse({ itemsPath: "steps.http_1.body.rows" });
    assert.deepEqual(parsed, {
      itemsPath: "steps.http_1.body.rows",
      itemAlias: "item"
    });
  });

  it("rejects unsafe itemsPath and reserved itemAlias", () => {
    assert.equal(loopNodeConfigSchema.safeParse({ itemsPath: "trigger.__proto__" }).success, false);
    assert.equal(loopNodeConfigSchema.safeParse({ itemsPath: "trigger.rows", itemAlias: "loop" }).success, false);
    assert.equal(loopNodeConfigSchema.safeParse({ itemsPath: "trigger.rows", itemAlias: "123bad" }).success, false);
  });
});

describe("connectorBlueprintSchema (Admin Connector Registry)", () => {
  const validBlueprint = {
    slug: "google_sheets_read",
    name: "Google Sheets Read",
    description: "Reads rows from a spreadsheet range",
    category: "action",
    authType: "bearer",
    inputFields: [
      { key: "spreadsheetId", label: "Spreadsheet ID", type: "text", required: true },
      { key: "range", label: "Range", type: "text", required: true, defaultValue: "Sheet1!A1:C20" }
    ],
    requestTemplate: {
      method: "GET",
      url: "https://sheets.googleapis.com/v4/spreadsheets/{{config.spreadsheetId}}/values/{{config.range}}",
      headers: { Accept: "application/json" },
      query: {}
    },
    responseTransform: "sheets_matrix_to_objects"
  };

  it("accepts a valid connector blueprint", () => {
    assert.equal(connectorBlueprintSchema.safeParse(validBlueprint).success, true);

    const basicFormBlueprint = {
      ...validBlueprint,
      slug: "twilio_basic_form",
      authType: "http_basic",
      requestTemplate: {
        method: "POST",
        url: "https://api.example.com/messages",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        query: {},
        bodyEncoding: "form_urlencoded",
        bodyTemplate: "To={{config.to}}&Body={{config.body}}"
      }
    };
    assert.equal(connectorBlueprintSchema.safeParse(basicFormBlueprint).success, true);
    assert.equal(
      connectorBlueprintSchema.safeParse({
        ...basicFormBlueprint,
        requestTemplate: {
          ...basicFormBlueprint.requestTemplate,
          bodyEncoding: "xml_invalid"
        }
      }).success,
      false
    );
  });

  it("blocks SSRF/metadata/loopback URLs and unsafe headers", () => {
    for (const badUrl of [
      "file:///etc/passwd",
      "http://169.254.169.254/latest/meta-data/",
      "http://metadata.google.internal/",
      "http://localhost:3001/auth/me",
      "http://127.0.0.1:6380/",
      "http://192.168.1.1/admin"
    ]) {
      const res = connectorBlueprintSchema.safeParse({
        ...validBlueprint,
        requestTemplate: { ...validBlueprint.requestTemplate, url: badUrl }
      });
      assert.equal(res.success, false, `Expected blocked URL: ${badUrl}`);
    }

    // Blocked auth header & CRLF injection
    assert.equal(
      connectorBlueprintSchema.safeParse({
        ...validBlueprint,
        requestTemplate: {
          ...validBlueprint.requestTemplate,
          headers: { Authorization: "Bearer hard-coded" }
        }
      }).success,
      false
    );
    assert.equal(
      connectorBlueprintSchema.safeParse({
        ...validBlueprint,
        requestTemplate: {
          ...validBlueprint.requestTemplate,
          headers: { "X-Custom": "ok\r\nEvil: true" }
        }
      }).success,
      false
    );
    // Duplicate input field keys
    assert.equal(
      connectorBlueprintSchema.safeParse({
        ...validBlueprint,
        inputFields: [validBlueprint.inputFields[0], validBlueprint.inputFields[0]]
      }).success,
      false
    );
  });
});
