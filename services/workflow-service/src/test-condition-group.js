
import { evaluateConditionGroup } from
  "../src/engine/condition-group-evaluator.js";

const context = {
  trigger: {
    orderAmount: 6500,
    city: "Delhi",
    isPremium: true
  }
};

const tests = [
  {
    name: "AND - both true",
    condition: {
      type: "group",
      operator: "AND",
      conditions: [
        {
          type: "rule",
          field: "trigger.orderAmount",
          comparison: "GREATER_THAN",
          value: 5000
        },
        {
          type: "rule",
          field: "trigger.city",
          comparison: "EQUALS",
          value: "Delhi"
        }
      ]
    },
    expected: true
  },
  {
    name: "AND - one false",
    condition: {
      type: "group",
      operator: "AND",
      conditions: [
        {
          type: "rule",
          field: "trigger.orderAmount",
          comparison: "GREATER_THAN",
          value: 5000
        },
        {
          type: "rule",
          field: "trigger.city",
          comparison: "EQUALS",
          value: "Mumbai"
        }
      ]
    },
    expected: false
  },
  {
    name: "OR - one true",
    condition: {
      type: "group",
      operator: "OR",
      conditions: [
        {
          type: "rule",
          field: "trigger.orderAmount",
          comparison: "GREATER_THAN",
          value: 10000
        },
        {
          type: "rule",
          field: "trigger.city",
          comparison: "EQUALS",
          value: "Delhi"
        }
      ]
    },
    expected: true
  },
  {
    name: "OR - both false",
    condition: {
      type: "group",
      operator: "OR",
      conditions: [
        {
          type: "rule",
          field: "trigger.orderAmount",
          comparison: "GREATER_THAN",
          value: 10000
        },
        {
          type: "rule",
          field: "trigger.city",
          comparison: "EQUALS",
          value: "Mumbai"
        }
      ]
    },
    expected: false
  },
  {
    name: "Nested AND with OR",
    condition: {
      type: "group",
      operator: "AND",
      conditions: [
        {
          type: "rule",
          field: "trigger.city",
          comparison: "EQUALS",
          value: "Delhi"
        },
        {
          type: "group",
          operator: "OR",
          conditions: [
            {
              type: "rule",
              field: "trigger.orderAmount",
              comparison: "GREATER_THAN",
              value: 10000
            },
            {
              type: "rule",
              field: "trigger.isPremium",
              comparison: "EQUALS",
              value: true
            }
          ]
        }
      ]
    },
    expected: true
  }
];

let passed = 0;

for (const test of tests) {
  try {
    const result = evaluateConditionGroup(test.condition, context);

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


const invalidTests = [
  {
    name: "Reject empty condition group",
    condition: {
      type: "group",
      operator: "AND",
      conditions: []
    }
  },
  {
    name: "Reject invalid group operator",
    condition: {
      type: "group",
      operator: "XOR",
      conditions: [
        {
          type: "rule",
          field: "trigger.city",
          comparison: "EQUALS",
          value: "Delhi"
        }
      ]
    }
  },
  {
    name: "Reject missing comparison value",
    condition: {
      type: "rule",
      field: "trigger.city",
      comparison: "EQUALS"
    }
  },
  {
    name: "Reject invalid condition type",
    condition: {
      type: "unknown"
    }
  },
  {
    name: "Reject explicit undefined comparison value",
    condition: {
      type: "rule",
      field: "trigger.city",
      comparison: "EQUALS",
      value: undefined
    }
  },
  {
    name: "Reject unsafe constructor field path",
    condition: {
      type: "rule",
      field: "trigger.constructor",
      comparison: "EXISTS"
    }
  }
];

let invalidPassed = 0;

for (const test of invalidTests) {
  try {
    evaluateConditionGroup(test.condition, context);
    console.log(`FAIL: ${test.name} - Invalid condition was accepted`);
  } catch (error) {
    console.log(`PASS: ${test.name}`);
    invalidPassed++;
  }
}

console.log(`\nInvalid tests: ${invalidPassed}/${invalidTests.length} passed`);

if (passed !== tests.length || invalidPassed !== invalidTests.length) {
  process.exitCode = 1;
}

