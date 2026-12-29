
import { getNextEdges } from "../src/engine/branch-selector.js";

const workflow = {
  edges: [
    {
      id: "edge-1",
      source: "condition-1",
      sourceHandle: "true",
      target: "vip-action"
    },
    {
      id: "edge-2",
      source: "condition-1",
      sourceHandle: "false",
      target: "regular-action"
    },
    {
      id: "edge-3",
      source: "other-node",
      target: "other-action"
    }
  ]
};

const tests = [
  {
    name: "TRUE branch selection",
    result: true,
    expected: "vip-action"
  },
  {
    name: "FALSE branch selection",
    result: false,
    expected: "regular-action"
  }
];

let passed = 0;

for (const test of tests) {
  try {
    const edges = getNextEdges(workflow, "condition-1", test.result);

    if (edges.length === 1 && edges[0].target === test.expected) {
      console.log(`PASS: ${test.name}`);
      passed++;
    } else {
      console.log(`FAIL: ${test.name}`);
    }
  } catch (error) {
    console.log(`ERROR: ${test.name} - ${error.message}`);
  }
}

console.log(`\nResult: ${passed}/${tests.length} tests passed`);

if (passed !== tests.length) {
  process.exitCode = 1;
}



