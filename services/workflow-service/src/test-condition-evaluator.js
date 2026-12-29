
import { evaluateCondition } from "../src/engine/condition-evaluator.js";

const context = {
  trigger: {
    customerName: "Rahul",
    orderAmount: 6500,
    city: "Delhi",
    tags: ["premium", "new"]
  }
};

const tests = [
  {
    name: "Greater than",
    condition: {
      field: "trigger.orderAmount",
      operator: "GREATER_THAN",
      value: 5000
    },
    expected: true
  },
  {
    name: "Less than",
    condition: {
      field: "trigger.orderAmount",
      operator: "LESS_THAN",
      value: 5000
    },
    expected: false
  },
  {
    name: "Equals",
    condition: {
      field: "trigger.city",
      operator: "EQUALS",
      value: "Delhi"
    },
    expected: true
  },
  {
    name: "Not equals",
    condition: {
      field: "trigger.city",
      operator: "NOT_EQUALS",
      value: "Mumbai"
    },
    expected: true
  },
  {
    name: "Contains string",
    condition: {
      field: "trigger.customerName",
      operator: "CONTAINS",
      value: "Rah"
    },
    expected: true
  },
  {
    name: "Contains array item",
    condition: {
      field: "trigger.tags",
      operator: "CONTAINS",
      value: "premium"
    },
    expected: true
  },
  {
    name: "Property exists",
    condition: {
      field: "trigger.city",
      operator: "EXISTS"
    },
    expected: true
  },
  {
    name: "Property missing",
    condition: {
      field: "trigger.email",
      operator: "EXISTS"
    },
    expected: false
  }
];

let passed = 0;

for (const test of tests) {
  try {
    const result = evaluateCondition(test.condition, context);

    if (result === test.expected) {
      console.log(`PASS: ${test.name}`);
      passed++;
    } else {
      console.log(`FAIL: ${test.name}`);
      console.log(`Expected: ${test.expected}, Received: ${result}`);
    }
  } catch (error) {
    console.log(`ERROR: ${test.name} - ${error.message}`);
  }
}

console.log(`\nResult: ${passed}/${tests.length} tests passed`);

const errorTests = [
  {
    name: "Reject mismatched GREATER_THAN types (string vs number)",
    condition: {
      field: "trigger.city",
      operator: "GREATER_THAN",
      value: 10
    }
  },
  {
    name: "Reject NaN GREATER_THAN value",
    condition: {
      field: "trigger.orderAmount",
      operator: "GREATER_THAN",
      value: Number.NaN
    }
  },
  {
    name: "Reject unsafe __proto__ path",
    condition: {
      field: "trigger.__proto__",
      operator: "EXISTS"
    }
  }
];

let errorPassed = 0;

for (const test of errorTests) {
  try {
    evaluateCondition(test.condition, context);
    console.log(`FAIL: ${test.name} - expected error`);
  } catch {
    console.log(`PASS: ${test.name}`);
    errorPassed++;
  }
}

console.log(`Error tests: ${errorPassed}/${errorTests.length} passed`);

if (passed !== tests.length || errorPassed !== errorTests.length) {
  process.exitCode = 1;
}
