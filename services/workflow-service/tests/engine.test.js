import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import "../src/registry/register-builtins.js";
import {
  getAllNodes,
  hasNode,
  getNode,
  registerNode
} from "../src/registry/node-registry.js";
import { evaluateCondition } from "../src/engine/condition-evaluator.js";
import { evaluateConditionGroup } from "../src/engine/condition-group-evaluator.js";
import { resolveData } from "../src/engine/data-mapper.js";
import {
  interpolateTemplate,
  interpolateObject
} from "../src/engine/template-interpolator.js";
import {
  createExecutionContext,
  saveNodeOutput
} from "../src/engine/execution-context.js";
import {
  executeWorkflow,
  sanitizeForStepLog
} from "../src/engine/workflow-executor.js";
import { assertSafeHttpUrl } from "../src/nodes/http-request.node.js";
import {
  parseEncryptionKey,
  encryptSecretObject,
  decryptSecretObject
} from "../src/security/credentials-crypto.js";
import {
  isValidTimezone,
  validateScheduleConfig
} from "../src/schedule/cron-validator.js";
import { llmNode } from "../src/nodes/llm.node.js";
import { sendEmailNode } from "../src/nodes/send-email.node.js";
import {
  buildGeneratorSystemPrompt,
  extractJsonObject,
  generateWorkflowDraft,
  stripSecretsFromDefinition,
  editWorkflowWithAi,
  formatConnectorCatalogSummary,
  GENERATOR_MAX_TOKENS,
  WorkflowGenerationError
} from "../src/workflow/workflow-generator.js";
import {
  connectorNode,
  transformSheetsMatrixToObjects
} from "../src/nodes/connector.node.js";
import { authorizeOrganization } from "../src/middleware/authorize-organization.js";
import {
  estimateLlmCostUsd,
  aggregateExecutionTelemetry
} from "../src/engine/telemetry.js";
import {
  MAX_IDEMPOTENCY_KEY_LENGTH,
  extractIdempotencyKey,
  buildIdempotencyRedisKey,
  claimIdempotencyKey,
  finalizeIdempotencyKey,
  releaseIdempotencyKey
} from "../src/webhook/idempotency.js";

describe("node-registry", () => {
  it("registers all 11 built-in nodes", () => {
    const types = getAllNodes().map((n) => n.type);
    assert.equal(types.length, 11);
    for (const expected of [
      "trigger.manual",
      "trigger.webhook",
      "trigger.schedule",
      "action.log",
      "action.http_request",
      "action.send_email",
      "action.llm",
      "action.connector",
      "logic.loop",
      "logic.merge",
      "condition.if"
    ]) {
      assert.equal(hasNode(expected), true, `Missing node: ${expected}`);
    }
  });

  it("rejects duplicate node registrations", () => {
    assert.throws(() => registerNode(getNode("action.log")), /already registered/);
  });
});

describe("condition-evaluator & condition-group-evaluator", () => {
  const ctx = {
    trigger: { name: "Rahul", amount: 6500, tags: ["vip", "new"], city: "Delhi" }
  };

  it("evaluates comparisons and nested AND/OR groups", () => {
    assert.equal(
      evaluateCondition({ field: "trigger.amount", operator: "GREATER_THAN", value: 5000 }, ctx),
      true
    );
    assert.equal(
      evaluateCondition({ field: "trigger.tags", operator: "CONTAINS", value: "vip" }, ctx),
      true
    );
    assert.equal(
      evaluateCondition({ field: "trigger.email", operator: "EXISTS" }, ctx),
      false
    );
    assert.equal(
      evaluateConditionGroup(
        {
          type: "group",
          operator: "AND",
          conditions: [
            { type: "rule", field: "trigger.city", comparison: "EQUALS", value: "Delhi" },
            {
              type: "group",
              operator: "OR",
              conditions: [
                { type: "rule", field: "trigger.amount", comparison: "GREATER_THAN", value: 10000 },
                { type: "rule", field: "trigger.name", comparison: "CONTAINS", value: "Rah" }
              ]
            }
          ]
        },
        ctx
      ),
      true
    );
  });

  it("rejects mismatched ordering types, NaN, and unsafe paths", () => {
    assert.throws(
      () => evaluateCondition({ field: "trigger.city", operator: "GREATER_THAN", value: 10 }, ctx),
      /two numbers or two strings/
    );
    assert.throws(
      () => evaluateCondition({ field: "trigger.amount", operator: "LESS_THAN", value: NaN }, ctx),
      /two numbers or two strings/
    );
    assert.throws(
      () => evaluateCondition({ field: "trigger.__proto__", operator: "EXISTS" }, ctx),
      /Unsafe/
    );
  });
});

describe("data-mapper (exact-match expressions)", () => {
  const ctx = {
    trigger: { user: { name: "Priya", score: 99 } },
    llm1: { text: "Hello from LLM" }
  };

  it("resolves exact-match expressions, steps alias, and preserves types", () => {
    assert.equal(resolveData("{{trigger.user.score}}", ctx), 99);
    assert.equal(resolveData("{{steps.llm1.text}}", ctx), "Hello from LLM");
    assert.deepEqual(
      resolveData({ name: "{{trigger.user.name}}", static: true }, ctx),
      { name: "Priya", static: true }
    );
  });

  it("rejects missing paths, empty paths, and unsafe keys", () => {
    assert.throws(() => resolveData("{{trigger.user.missing}}", ctx), /Data not found/);
    assert.throws(() => resolveData("{{steps.__proto__}}", ctx), /Invalid data path/);
    assert.throws(() => resolveData("{{   }}", ctx), /Invalid data path/);
    assert.throws(() => resolveData("{{trigger.constructor}}", ctx), /Invalid data path/);
    assert.throws(
      () => resolveData(JSON.parse('{"__proto__":"bad"}'), ctx),
      /Invalid data key/
    );
  });
});

describe("template-interpolator", () => {
  const ctx = {
    input: { name: "Ananya" },
    trigger: { body: { email: "ananya@example.com" } },
    node1: { data: { id: "ord_123" } }
  };

  it("interpolates inline paths, steps alias, and replaces missing values with empty string", () => {
    assert.equal(
      interpolateTemplate(
        "Hi {{input.name}}, {{trigger.body.email}}, {{steps.node1.data.id}}, {{trigger.body.none}}",
        ctx
      ),
      "Hi Ananya, ananya@example.com, ord_123, "
    );
    assert.deepEqual(
      interpolateObject({ subject: "Order {{steps.node1.data.id}}" }, ctx),
      { subject: "Order ord_123" }
    );
  });

  it("blocks prototype-pollution keys in paths and objects", () => {
    assert.throws(() => interpolateTemplate("{{__proto__.x}}", ctx), /Unsafe template path/);
    assert.throws(() => interpolateTemplate("{{trigger.constructor}}", ctx), /Unsafe template path/);
    assert.throws(() => interpolateTemplate("{{a.prototype.b}}", ctx), /Unsafe template path/);
    assert.throws(
      () => interpolateObject(JSON.parse('{"__proto__":"bad"}'), ctx),
      /Unsafe object key/
    );
  });
});

describe("execution-context", () => {
  it("isolates contexts and blocks reserved node IDs", () => {
    const c1 = createExecutionContext({ x: 1 });
    const c2 = createExecutionContext({ x: 2 });
    saveNodeOutput(c1, "step-1", { ok: true });
    assert.equal(c1["step-1"].ok, true);
    assert.equal(c2["step-1"], undefined);

    for (const bad of ["input", "trigger", "__proto__", "prototype", "constructor"]) {
      assert.throws(() => saveNodeOutput(c1, bad, {}), /Reserved node ID/);
    }
  });
});

describe("SSRF guard (assertSafeHttpUrl)", () => {
  it("blocks non-http schemes, metadata hosts, loopback, and private IPs when dev flag is false", async () => {
    const output = await new Promise((resolve, reject) => {
      const child = spawn(
        "node",
        [
          "--input-type=module",
          "-e",
          `
          import assert from "node:assert/strict";
          import { assertSafeHttpUrl } from "file:///c:/Orkiva/services/workflow-service/src/nodes/http-request.node.js";
          for (const url of [
            "file:///etc/passwd",
            "ftp://example.com/a",
            "http://169.254.169.254/latest/meta-data/",
            "http://metadata.google.internal/",
            "http://127.0.0.1:8080/",
            "http://localhost:3001/",
            "http://10.0.0.1/",
            "http://192.168.1.1/",
            "http://[::1]:8080/"
          ]) {
            await assert.rejects(() => assertSafeHttpUrl(url));
          }
          const ok = await assertSafeHttpUrl("https://93.184.216.34/webhook");
          assert.equal(ok.protocol, "https:");
          console.log("SSRF_UNIT_OK");
          `
        ],
        {
          cwd: "c:/Orkiva",
          env: { ...process.env, ALLOW_PRIVATE_WEBHOOK_TARGETS: "false" },
          stdio: ["ignore", "pipe", "pipe"]
        }
      );
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += d.toString()));
      child.stderr.on("data", (d) => (err += d.toString()));
      child.on("exit", (code) => {
        if (code === 0) resolve(out);
        else reject(new Error(`SSRF check failed (${code}): ${err}`));
      });
    });
    assert.ok(output.includes("SSRF_UNIT_OK"));
  });

  it("always blocks metadata IP even in current process", async () => {
    await assert.rejects(
      () => assertSafeHttpUrl("http://169.254.169.254/latest/meta-data/"),
      /Blocked metadata host/
    );
  });
});

describe("workflow-executor", () => {
  const wf = {
    schemaVersion: 1,
    name: "VIP Check",
    triggerNodeId: "t1",
    nodes: [
      { id: "t1", type: "trigger.manual", name: "Trigger", config: {} },
      {
        id: "c1",
        type: "condition.if",
        name: "Is VIP",
        config: {
          condition: {
            type: "rule",
            field: "trigger.amount",
            comparison: "GREATER_THAN",
            value: 5000
          }
        }
      },
      { id: "a_vip", type: "action.log", name: "VIP", config: { message: "{{trigger.name}}" } },
      { id: "a_reg", type: "action.log", name: "Regular", config: { message: "Regular" } }
    ],
    edges: [
      { id: "e1", source: "t1", target: "c1" },
      { id: "e2", source: "c1", sourceHandle: "true", target: "a_vip" },
      { id: "e3", source: "c1", sourceHandle: "false", target: "a_reg" }
    ]
  };

  it("executes TRUE and FALSE branches with dynamic mapping", async () => {
    const t = await executeWorkflow(wf, { name: "Rahul", amount: 6500 });
    assert.equal(t.status, "COMPLETED");
    assert.equal(t.executionLogs[2].nodeId, "a_vip");
    assert.equal(t.executionLogs[2].output.message, "Rahul");

    const f = await executeWorkflow(wf, { name: "Amit", amount: 1000 });
    assert.equal(f.status, "COMPLETED");
    assert.equal(f.executionLogs[2].nodeId, "a_reg");
  });

  it("fails cleanly for unregistered nodes and missing data", async () => {
    const unknown = {
      ...wf,
      nodes: wf.nodes.map((n) => (n.id === "a_vip" ? { ...n, type: "action.unknown" } : n))
    };
    const r1 = await executeWorkflow(unknown, { name: "Rahul", amount: 6500 });
    assert.equal(r1.status, "FAILED");
    assert.match(r1.error, /Node type not registered/);

    const missing = {
      ...wf,
      nodes: wf.nodes.map((n) =>
        n.id === "a_vip" ? { ...n, config: { message: "{{trigger.missing}}" } } : n
      )
    };
    const r2 = await executeWorkflow(missing, { name: "Rahul", amount: 6500 });
    assert.equal(r2.status, "FAILED");
    assert.match(r2.error, /Data not found/);
  });
});

describe("credentials-crypto (AES-256-GCM)", () => {
  const hexKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

  it("parses valid 64-char hex and 32-byte base64 keys and rejects invalid keys", () => {
    assert.equal(parseEncryptionKey(hexKey).length, 32);
    const b64Key = Buffer.from(hexKey, "hex").toString("base64");
    assert.equal(parseEncryptionKey(b64Key).length, 32);
    assert.throws(() => parseEncryptionKey(""));
    assert.throws(() => parseEncryptionKey("too-short"));
  });

  it("round-trips secrets with unique IVs per encryption", () => {
    const payload = { token: "sk_live_secret_123", nested: { ok: true } };
    const e1 = encryptSecretObject(payload, hexKey);
    const e2 = encryptSecretObject(payload, hexKey);
    assert.notEqual(e1.iv, e2.iv);
    assert.notEqual(e1.encryptedData, e2.encryptedData);
    assert.equal(e1.keyVersion, 1);
    assert.deepEqual(decryptSecretObject(e1, hexKey), payload);
    assert.deepEqual(decryptSecretObject(e2, hexKey), payload);
  });

  it("rejects tampered ciphertext or authTag", () => {
    const enc = encryptSecretObject({ secret: "abc" }, hexKey);
    const badCipher = Buffer.from(enc.encryptedData, "base64");
    badCipher[0] ^= 0xff;
    assert.throws(() =>
      decryptSecretObject({ ...enc, encryptedData: badCipher.toString("base64") }, hexKey)
    );

    const badTag = Buffer.from(enc.authTag, "base64");
    badTag[0] ^= 0xff;
    assert.throws(() =>
      decryptSecretObject({ ...enc, authTag: badTag.toString("base64") }, hexKey)
    );
  });
});

describe("executor hooks, retries, timeouts, cancellation & redaction", () => {
  it("redacts sensitive keys in step logs", () => {
    const clean = sanitizeForStepLog({
      secret: "abc",
      headers: { Authorization: "Bearer xyz", "x-ok": "yes" },
      nested: { apiKey: "123", name: "safe" }
    });
    assert.equal(clean.secret, "[REDACTED]");
    assert.equal(clean.headers.Authorization, "[REDACTED]");
    assert.equal(clean.headers["x-ok"], "yes");
    assert.equal(clean.nested.apiKey, "[REDACTED]");
    assert.equal(clean.nested.name, "safe");
  });

  it("retries a flaky node and calls lifecycle hooks", async () => {
    const { z } = await import("zod");
    let calls = 0;
    const flakyType = "action.p23_flaky_test";
    if (!hasNode(flakyType)) {
      registerNode({
        type: flakyType,
        category: "action",
        name: "Flaky Test Node",
        configSchema: z.object({}),
        async execute() {
          calls++;
          if (calls === 1) throw new Error("transient glitch");
          return { recovered: true };
        }
      });
    }

    const events = [];
    const res = await executeWorkflow(
      {
        schemaVersion: 1,
        name: "Retry Test",
        triggerNodeId: "t1",
        nodes: [
          { id: "t1", type: "trigger.manual", name: "T", config: {} },
          { id: "f1", type: flakyType, name: "F", config: { maxRetries: 1 } }
        ],
        edges: [{ id: "e1", source: "t1", target: "f1" }]
      },
      {},
      {
        onStepStart: (e) => events.push(`start:${e.nodeId}:${e.attempt}`),
        onStepFail: (e) => events.push(`fail:${e.nodeId}:${e.attempt}`),
        onStepComplete: (e) => events.push(`done:${e.nodeId}:${e.attempt}`)
      }
    );

    assert.equal(res.status, "COMPLETED");
    assert.equal(calls, 2);
    assert.deepEqual(events, [
      "start:t1:1",
      "done:t1:1",
      "start:f1:1",
      "fail:f1:1",
      "start:f1:2",
      "done:f1:2"
    ]);
  });

  it("times out a slow node when exceeding timeoutMs", async () => {
    const { z } = await import("zod");
    const slowType = "action.p23_slow_test";
    if (!hasNode(slowType)) {
      registerNode({
        type: slowType,
        category: "action",
        name: "Slow Test Node",
        configSchema: z.object({}),
        async execute() {
          await new Promise((r) => setTimeout(r, 300));
          return { ok: true };
        }
      });
    }

    const res = await executeWorkflow(
      {
        schemaVersion: 1,
        name: "Timeout Test",
        triggerNodeId: "t1",
        nodes: [
          { id: "t1", type: "trigger.manual", name: "T", config: {} },
          { id: "s1", type: slowType, name: "S", config: { timeoutMs: 80 } }
        ],
        edges: [{ id: "e1", source: "t1", target: "s1" }]
      },
      {}
    );
    assert.equal(res.status, "FAILED");
    assert.match(res.error, /timed out/i);
  });

  it("stops before next node when isCancelled returns true", async () => {
    let checks = 0;
    const res = await executeWorkflow(
      {
        schemaVersion: 1,
        name: "Cancel Test",
        triggerNodeId: "t1",
        nodes: [
          { id: "t1", type: "trigger.manual", name: "T", config: {} },
          { id: "a1", type: "action.log", name: "A", config: { message: "never" } }
        ],
        edges: [{ id: "e1", source: "t1", target: "a1" }]
      },
      {},
      {
        isCancelled: () => {
          checks++;
          return checks >= 3;
        }
      }
    );
    assert.equal(res.status, "CANCELLED");
    assert.equal(res.executionLogs.length, 1);
  });
});

describe("cron-validator", () => {
  it("accepts valid cron expressions and IANA timezones", () => {
    assert.equal(isValidTimezone("UTC"), true);
    assert.equal(isValidTimezone("Asia/Kolkata"), true);
    const out = validateScheduleConfig({
      cron: "*/15 * * * *",
      timezone: "Asia/Kolkata"
    });
    assert.equal(out.cron, "*/15 * * * *");
    assert.equal(out.timezone, "Asia/Kolkata");
    assert.ok(out.nextRunAt instanceof Date);
  });

  it("rejects invalid cron expressions and invalid timezones", () => {
    assert.equal(isValidTimezone("Mars/Olympus"), false);
    assert.throws(() => validateScheduleConfig({ cron: "" }));
    assert.throws(() => validateScheduleConfig({ cron: "99 99 * * *" }));
    assert.throws(() =>
      validateScheduleConfig({ cron: "0 9 * * *", timezone: "Invalid/Zone" })
    );
  });
});

describe("action.llm", () => {
  it("executes mock provider with interpolated prompt & systemPrompt", async () => {
    const out = await llmNode.execute(
      {
        provider: "mock",
        systemPrompt: "Be concise for {{input.tier}}",
        prompt: "Summarize lead {{trigger.body.name}}",
        temperature: 0.2,
        maxTokens: 256,
        timeoutMs: 5000
      },
      { input: { tier: "SMB" }, trigger: { body: { name: "Riya" } } }
    );
    assert.equal(out.provider, "mock");
    assert.equal(out.model, "mock-llm-v1");
    assert.equal(out.text, "[mock:mock-llm-v1] (Be concise for SMB) Summarize lead Riya");
    assert.equal(out.finishReason, "stop");
    assert.ok(out.usage.totalTokens > 0);
  });

  it("rejects non-mock providers without credentialId or organization context", async () => {
    await assert.rejects(
      () =>
        llmNode.execute(
          { provider: "openai", prompt: "Hi", temperature: 0.2, maxTokens: 100, timeoutMs: 5000 },
          {}
        ),
      /credentialId is required/
    );
    await assert.rejects(
      () =>
        llmNode.execute(
          {
            provider: "gemini",
            prompt: "Hi",
            credentialId: "11111111-1111-4111-8111-111111111111",
            temperature: 0.2,
            maxTokens: 100,
            timeoutMs: 5000
          },
          {},
          {}
        ),
      /Organization context is required/
    );
  });

  it("scrubs API key from provider error messages", async () => {
    const fakeKey = "sk-test-never-leak-me";
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: false,
      status: 401,
      text: async () => `Incorrect API key provided: ${fakeKey}`
    });
    try {
      const { prisma } = await import("@orkiva/database");
      const origFindFirst = prisma.credential.findFirst;
      const { encryptSecretObject } = await import("../src/security/credentials-crypto.js");
      const { env } = await import("../src/config/env.js");
      const enc = encryptSecretObject({ apiKey: fakeKey }, env.credentialsEncryptionKey);
      prisma.credential.findFirst = async () => ({
        id: "11111111-1111-4111-8111-111111111111",
        name: "Mocked",
        provider: "openai",
        ...enc
      });

      try {
        await assert.rejects(
          () =>
            llmNode.execute(
              {
                provider: "openai",
                prompt: "Hello",
                credentialId: "11111111-1111-4111-8111-111111111111",
                temperature: 0.2,
                maxTokens: 100,
                timeoutMs: 5000
              },
              {},
              { organizationId: "22222222-2222-4222-8222-222222222222" }
            ),
          (err) => {
            assert.equal(err.message.includes(fakeKey), false, "API key leaked in error!");
            assert.match(err.message, /\[REDACTED\]/);
            return true;
          }
        );
      } finally {
        prisma.credential.findFirst = origFindFirst;
      }
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("supports provider 'groq' validation, request shape, and error/timeout key scrubbing", async () => {
    // Requires credentialId for non-mock groq provider
    await assert.rejects(
      () =>
        llmNode.execute(
          { provider: "groq", prompt: "Hi", temperature: 0.2, maxTokens: 100, timeoutMs: 5000 },
          {}
        ),
      /credentialId is required/
    );

    const parsed = llmNode.configSchema.parse({ provider: "groq", prompt: "Summarize" });
    assert.equal(parsed.provider, "groq");

    const fakeKey = "gsk_test_never_leak_groq_key";
    const origFetch = globalThis.fetch;
    const { prisma } = await import("@orkiva/database");
    const origFindFirst = prisma.credential.findFirst;
    const { encryptSecretObject } = await import("../src/security/credentials-crypto.js");
    const { env } = await import("../src/config/env.js");
    const enc = encryptSecretObject({ apiKey: fakeKey }, env.credentialsEncryptionKey);
    prisma.credential.findFirst = async () => ({
      id: "11111111-1111-4111-8111-111111111111",
      name: "Groq Key",
      provider: "groq",
      ...enc
    });

    try {
      // 1. Verify OpenAI-compatible Groq request shape & normalized response
      let capturedUrl;
      let capturedInit;
      globalThis.fetch = async (url, init) => {
        capturedUrl = url;
        capturedInit = init;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            model: "qwen/qwen3.8-27b",
            choices: [
              {
                message: { content: "Groq summary ok" },
                finish_reason: "stop"
              }
            ],
            usage: {
              prompt_tokens: 12,
              completion_tokens: 5,
              total_tokens: 17
            }
          })
        };
      };

      const res = await llmNode.execute(
        {
          provider: "groq",
          prompt: "Lead: {{trigger.name}}",
          systemPrompt: "Be concise",
          credentialId: "11111111-1111-4111-8111-111111111111",
          temperature: 0.3,
          maxTokens: 200,
          timeoutMs: 5000
        },
        { trigger: { name: "Riya" } },
        { organizationId: "22222222-2222-4222-8222-222222222222" }
      );

      assert.equal(capturedUrl, "https://api.groq.com/openai/v1/chat/completions");
      assert.equal(capturedInit.method, "POST");
      assert.equal(capturedInit.redirect, "error");
      assert.equal(capturedInit.headers.Authorization, `Bearer ${fakeKey}`);
      const payload = JSON.parse(capturedInit.body);
      assert.equal(payload.model, "qwen/qwen3.8-27b");
      assert.equal(payload.temperature, 0.3);
      assert.equal(payload.max_tokens, 200);
      assert.deepEqual(payload.messages, [
        { role: "system", content: "Be concise" },
        { role: "user", content: "Lead: Riya" }
      ]);
      assert.deepEqual(res, {
        provider: "groq",
        model: "qwen/qwen3.8-27b",
        text: "Groq summary ok",
        finishReason: "stop",
        usage: {
          promptTokens: 12,
          completionTokens: 5,
          totalTokens: 17
        }
      });

      // 2. Scrub Groq API key from HTTP error response
      globalThis.fetch = async () => ({
        ok: false,
        status: 401,
        text: async () => `Invalid API key: ${fakeKey}`
      });

      await assert.rejects(
        () =>
          llmNode.execute(
            {
              provider: "groq",
              prompt: "Hello",
              credentialId: "11111111-1111-4111-8111-111111111111",
              temperature: 0.2,
              maxTokens: 100,
              timeoutMs: 5000
            },
            {},
            { organizationId: "22222222-2222-4222-8222-222222222222" }
          ),
        (err) => {
          assert.equal(err.message.includes(fakeKey), false, "Groq API key leaked!");
          assert.match(err.message, /Groq request failed \(401\)/);
          assert.match(err.message, /\[REDACTED\]/);
          return true;
        }
      );

      // 3. Handle timeout cleanly without leaking key
      globalThis.fetch = async () => {
        const err = new Error(`Request aborted for ${fakeKey}`);
        err.name = "TimeoutError";
        throw err;
      };

      await assert.rejects(
        () =>
          llmNode.execute(
            {
              provider: "groq",
              prompt: "Hello",
              credentialId: "11111111-1111-4111-8111-111111111111",
              temperature: 0.2,
              maxTokens: 100,
              timeoutMs: 1200
            },
            {},
            { organizationId: "22222222-2222-4222-8222-222222222222" }
          ),
        (err) => {
          assert.equal(err.message.includes(fakeKey), false, "Groq API key leaked on timeout!");
          assert.match(err.message, /timed out after 1200ms/);
          return true;
        }
      );
    } finally {
      prisma.credential.findFirst = origFindFirst;
      globalThis.fetch = origFetch;
    }
  });
});

describe("workflow-generator (P3-2)", () => {
  it("builds a grounded system prompt with all 11 registered nodes", () => {
    const sys = buildGeneratorSystemPrompt();
    for (const type of [
      "trigger.manual",
      "trigger.webhook",
      "trigger.schedule",
      "action.log",
      "action.http_request",
      "action.send_email",
      "action.llm",
      "action.connector",
      "logic.loop",
      "logic.merge",
      "condition.if"
    ]) {
      assert.match(sys, new RegExp(type.replace(".", "\\.")));
    }
    assert.match(sys, /JSON ONLY/);
  });

  it("extracts JSON from fenced markdown and rejects non-JSON", () => {
    const parsed = extractJsonObject('```json\n{"name":"Demo"}\n```');
    assert.deepEqual(parsed, { name: "Demo" });
    assert.throws(() => extractJsonObject("no json here"), /Invalid JSON/);
  });

  it("generates a valid draft with mock provider and auto-layout positions", async () => {
    const draft = await generateWorkflowDraft({
      prompt: "When a webhook arrives, summarize the lead with Groq AI and email sales",
      provider: "mock"
    });
    assert.equal(draft.provider, "mock");
    assert.equal(draft.repaired, false);
    assert.equal(draft.definition.schemaVersion, 1);
    assert.equal(draft.definition.nodes[0].type, "trigger.webhook");
    assert.ok(draft.definition.nodes.some((n) => n.type === "action.llm"));
    assert.ok(draft.definition.nodes.some((n) => n.type === "action.send_email"));
    assert.ok(
      draft.definition.nodes.every(
        (n) => typeof n.position?.x === "number" && typeof n.position?.y === "number"
      )
    );
  });

  it("requires credentialId for non-mock providers", async () => {
    await assert.rejects(
      () =>
        generateWorkflowDraft(
          { prompt: "Send a daily email summary", provider: "groq" },
          { organizationId: "22222222-2222-4222-8222-222222222222" }
        ),
      (err) => err instanceof WorkflowGenerationError && err.statusCode === 400
    );
  });

  it("performs 1 bounded repair retry and succeeds with warning for missing LLM credentialId", async () => {
    let calls = 0;
    const seenPrompts = [];
    const draft = await generateWorkflowDraft(
      {
        prompt: "Every morning summarize metrics with Groq",
        provider: "groq",
        credentialId: "11111111-1111-4111-8111-111111111111"
      },
      {
        organizationId: "22222222-2222-4222-8222-222222222222",
        llmCaller: async (args) => {
          calls++;
          seenPrompts.push(args.prompt);
          if (calls === 1) {
            // Invalid: bad cron + unknown node type
            return {
              provider: "groq",
              model: "qwen/qwen3.8-27b",
              text: JSON.stringify({
                name: "Morning Metrics",
                definition: {
                  schemaVersion: 1,
                  name: "Morning Metrics",
                  triggerNodeId: "t1",
                  nodes: [
                    { id: "t1", type: "trigger.schedule", name: "Sched", config: { cron: "not-a-cron" } },
                    { id: "a1", type: "action.slack", name: "Slack", config: {} }
                  ],
                  edges: [{ id: "e1", source: "t1", target: "a1" }]
                }
              })
            };
          }
          // Repaired output
          return {
            provider: "groq",
            model: "qwen/qwen3.8-27b",
            text: JSON.stringify({
              name: "Morning Metrics",
              description: "Daily Groq summary",
              definition: {
                schemaVersion: 1,
                name: "Morning Metrics",
                triggerNodeId: "t1",
                nodes: [
                  { id: "t1", type: "trigger.schedule", name: "Sched", config: { cron: "0 9 * * *", timezone: "UTC" } },
                  { id: "a1", type: "action.llm", name: "Summarize", config: { provider: "groq", prompt: "Summarize" } }
                ],
                edges: [{ id: "e1", source: "t1", target: "a1" }]
              }
            })
          };
        }
      }
    );

    assert.equal(calls, 2);
    assert.match(seenPrompts[1], /failed validation/);
    assert.equal(draft.repaired, true);
    assert.equal(draft.provider, "groq");
    assert.equal(draft.model, "qwen/qwen3.8-27b");
    assert.ok(draft.warnings.length >= 1);
  });

  it("throws 422 after 1 failed repair retry (e.g., persistent cycle)", async () => {
    let calls = 0;
    await assert.rejects(
      () =>
        generateWorkflowDraft(
          {
            prompt: "Looping workflow test",
            provider: "groq",
            credentialId: "11111111-1111-4111-8111-111111111111"
          },
          {
            organizationId: "22222222-2222-4222-8222-222222222222",
            llmCaller: async () => {
              calls++;
              return {
                provider: "groq",
                model: "qwen/qwen3.8-27b",
                text: JSON.stringify({
                  name: "Cyclic Flow",
                  definition: {
                    schemaVersion: 1,
                    name: "Cyclic Flow",
                    triggerNodeId: "t1",
                    nodes: [
                      { id: "t1", type: "trigger.manual", name: "Start", config: {} },
                      { id: "a1", type: "action.log", name: "Log A", config: { message: "a" } },
                      { id: "a2", type: "action.log", name: "Log B", config: { message: "b" } }
                    ],
                    edges: [
                      { id: "e1", source: "t1", target: "a1" },
                      { id: "e2", source: "a1", target: "a2" },
                      { id: "e3", source: "a2", target: "a1" }
                    ]
                  }
                })
              };
            }
          }
        ),
      (err) => {
        assert.ok(err instanceof WorkflowGenerationError);
        assert.equal(err.statusCode, 422);
        assert.equal(calls, 2);
        assert.ok(err.errors.some((e) => /cycle/i.test(e.message)));
        return true;
      }
    );
  });
});

describe("parallel DAG execution & logic.merge (P3-3)", () => {
  it("runs independent fan-out branches concurrently and merges with wait_all", async () => {
    const { z } = await import("zod");
    const testNodeType = "action.test_parallel_delay";
    if (!hasNode(testNodeType)) {
      registerNode({
        type: testNodeType,
        category: "action",
        name: "Test Delay",
        configSchema: z.object({
          label: z.string(),
          delayMs: z.number().int().min(0).max(1000)
        }),
        async execute(cfg) {
          const startedAt = Date.now();
          await new Promise((r) => setTimeout(r, cfg.delayMs));
          const finishedAt = Date.now();
          return { label: cfg.label, startedAt, finishedAt };
        }
      });
    }

    const wf = {
      schemaVersion: 1,
      name: "Parallel Fan-Out",
      triggerNodeId: "t1",
      nodes: [
        { id: "t1", type: "trigger.manual", name: "Start", config: {} },
        { id: "b1", type: testNodeType, name: "Branch 1", config: { label: "one", delayMs: 80 } },
        { id: "b2", type: testNodeType, name: "Branch 2", config: { label: "two", delayMs: 80 } },
        { id: "m1", type: "logic.merge", name: "Merge", config: { mode: "wait_all" } }
      ],
      edges: [
        { id: "e1", source: "t1", target: "b1" },
        { id: "e2", source: "t1", target: "b2" },
        { id: "e3", source: "b1", target: "m1" },
        { id: "e4", source: "b2", target: "m1" }
      ]
    };

    const res = await executeWorkflow(wf, {}, { maxConcurrency: 5 });
    assert.equal(res.status, "COMPLETED");

    const out1 = res.context.b1;
    const out2 = res.context.b2;
    assert.ok(out1 && out2);
    // Verify execution windows overlapped (true concurrency)
    assert.ok(
      out1.startedAt < out2.finishedAt && out2.startedAt < out1.finishedAt,
      `Expected overlapping execution windows: b1=[${out1.startedAt},${out1.finishedAt}] b2=[${out2.startedAt},${out2.finishedAt}]`
    );

    const mergeOut = res.context.m1;
    assert.equal(mergeOut.mode, "wait_all");
    assert.equal(mergeOut.count, 2);
    assert.equal(mergeOut.merged.b1.label, "one");
    assert.equal(mergeOut.merged.b2.label, "two");
  });

  it("handles a failing parallel branch without corrupting sibling step logs", async () => {
    const { z } = await import("zod");
    const testFailType = "action.test_parallel_fail";
    if (!hasNode(testFailType)) {
      registerNode({
        type: testFailType,
        category: "action",
        name: "Test Fail",
        configSchema: z.object({
          delayMs: z.number().int().min(0).max(1000),
          shouldFail: z.boolean()
        }),
        async execute(cfg) {
          await new Promise((r) => setTimeout(r, cfg.delayMs));
          if (cfg.shouldFail) {
            throw new Error("Simulated branch failure");
          }
          return { ok: true };
        }
      });
    }

    const events = [];
    const wf = {
      schemaVersion: 1,
      name: "Parallel Partial Fail",
      triggerNodeId: "t1",
      nodes: [
        { id: "t1", type: "trigger.manual", name: "Start", config: {} },
        { id: "ok_b", type: testFailType, name: "OK Branch", config: { delayMs: 80, shouldFail: false } },
        { id: "bad_b", type: testFailType, name: "Fail Branch", config: { delayMs: 20, shouldFail: true } },
        { id: "m1", type: "logic.merge", name: "Merge", config: { mode: "wait_all" } }
      ],
      edges: [
        { id: "e1", source: "t1", target: "ok_b" },
        { id: "e2", source: "t1", target: "bad_b" },
        { id: "e3", source: "ok_b", target: "m1" },
        { id: "e4", source: "bad_b", target: "m1" }
      ]
    };

    const res = await executeWorkflow(
      wf,
      {},
      {
        onStepComplete: ({ nodeId }) => events.push(`complete:${nodeId}`),
        onStepFail: ({ nodeId }) => events.push(`fail:${nodeId}`)
      }
    );

    assert.equal(res.status, "FAILED");
    assert.match(res.error, /Simulated branch failure/);
    assert.ok(events.includes("complete:ok_b"), "Sibling OK branch must settle cleanly");
    assert.ok(events.includes("fail:bad_b"), "Failing branch must record fail hook");
    assert.equal(
      res.executionLogs.find((l) => l.nodeId === "ok_b")?.status,
      "SUCCESS"
    );
    assert.equal(
      res.executionLogs.find((l) => l.nodeId === "bad_b")?.status,
      "FAILED"
    );
    // Downstream merge must NOT run when an upstream branch failed
    assert.equal(res.executionLogs.find((l) => l.nodeId === "m1"), undefined);
  });

  it("ignores skipped conditional branches in logic.merge wait_all", async () => {
    const wf = {
      schemaVersion: 1,
      name: "Conditional Merge",
      triggerNodeId: "t1",
      nodes: [
        { id: "t1", type: "trigger.manual", name: "Start", config: {} },
        {
          id: "c1",
          type: "condition.if",
          name: "High Value",
          config: {
            condition: {
              type: "rule",
              field: "trigger.amount",
              comparison: "GREATER_THAN",
              value: 100
            }
          }
        },
        { id: "b_yes", type: "action.log", name: "Yes", config: { message: "vip" } },
        { id: "b_no", type: "action.log", name: "No", config: { message: "std" } },
        { id: "m1", type: "logic.merge", name: "Join", config: { mode: "wait_all" } }
      ],
      edges: [
        { id: "e1", source: "t1", target: "c1" },
        { id: "e2", source: "c1", sourceHandle: "true", target: "b_yes" },
        { id: "e3", source: "c1", sourceHandle: "false", target: "b_no" },
        { id: "e4", source: "b_yes", target: "m1" },
        { id: "e5", source: "b_no", target: "m1" }
      ]
    };

    const res = await executeWorkflow(wf, { amount: 250 });
    assert.equal(res.status, "COMPLETED");
    assert.equal(res.context.m1.count, 1);
    assert.equal(res.context.m1.merged.b_yes.message, "vip");
    assert.equal("b_no" in res.context.m1.merged, false);
    assert.equal(
      res.executionLogs.find((l) => l.nodeId === "b_no")?.status,
      "SKIPPED"
    );
  });
});

describe("execution telemetry (P3-4)", () => {
  it("estimates LLM cost safely and falls back to 0 for mock or unknown models", () => {
    assert.equal(
      estimateLlmCostUsd({
        provider: "openai",
        model: "gpt-4o-mini",
        promptTokens: 1_000_000,
        completionTokens: 1_000_000
      }),
      0.75
    );
    assert.equal(
      estimateLlmCostUsd({
        provider: "mock",
        model: "mock-llm-v1",
        promptTokens: 5000,
        completionTokens: 5000
      }),
      0
    );
    assert.equal(
      estimateLlmCostUsd({
        provider: "unknown",
        model: "mystery-v9",
        promptTokens: 1000,
        completionTokens: 1000
      }),
      0
    );
    assert.equal(
      estimateLlmCostUsd(
        { provider: "groq", model: "custom-model", promptTokens: 1000, completionTokens: 2000 },
        { "groq:custom-model": { prompt: 1, completion: 2 } }
      ),
      0.005
    );
  });

  it("aggregates tokens and cost across successful action.llm steps only", () => {
    const telemetry = aggregateExecutionTelemetry([
      { nodeId: "t1", nodeType: "trigger.manual", status: "SUCCESS", output: {} },
      {
        nodeId: "llm1",
        nodeType: "action.llm",
        status: "SUCCESS",
        output: {
          provider: "openai",
          model: "gpt-4o-mini",
          text: "Hello",
          usage: { promptTokens: 1000, completionTokens: 500, totalTokens: 1500 }
        }
      },
      {
        nodeId: "llm2",
        nodeType: "action.llm",
        status: "SUCCESS",
        output: {
          provider: "mock",
          model: "mock-llm-v1",
          text: "Mock",
          usage: { promptTokens: 200, completionTokens: 100 }
        }
      },
      {
        nodeId: "llm3",
        nodeType: "action.llm",
        status: "FAILED",
        error: "timeout"
      }
    ]);

    assert.deepEqual(telemetry, {
      totalTokens: 1800,
      promptTokens: 1200,
      completionTokens: 600,
      estimatedCostUsd: 0.00045,
      llmStepCount: 2
    });

    assert.deepEqual(aggregateExecutionTelemetry(null), {
      totalTokens: 0,
      promptTokens: 0,
      completionTokens: 0,
      estimatedCostUsd: 0,
      llmStepCount: 0
    });
  });
});

describe("webhook idempotency (P3-5)", () => {
  it("validates Idempotency-Key and X-Idempotency-Key headers", () => {
    assert.deepEqual(extractIdempotencyKey({}), {
      present: false,
      valid: true,
      key: null
    });
    assert.deepEqual(extractIdempotencyKey({ "idempotency-key": "  evt_123  " }), {
      present: true,
      valid: true,
      key: "evt_123"
    });
    assert.deepEqual(extractIdempotencyKey({ "x-idempotency-key": "evt_456" }), {
      present: true,
      valid: true,
      key: "evt_456"
    });
    assert.equal(extractIdempotencyKey({ "idempotency-key": "   " }).valid, false);
    assert.equal(
      extractIdempotencyKey({ "idempotency-key": "a".repeat(MAX_IDEMPOTENCY_KEY_LENGTH + 1) }).valid,
      false
    );
    assert.equal(extractIdempotencyKey({ "idempotency-key": ["a", "b"] }).valid, false);
  });

  it("scopes Redis keys per workflow and hashes the raw key", () => {
    const rawKey = "sensitive-provider-event-999";
    const k1 = buildIdempotencyRedisKey("wf-1", rawKey);
    const k2 = buildIdempotencyRedisKey("wf-2", rawKey);
    assert.match(k1, /^idemp:webhook:wf-1:[0-9a-f]{64}$/);
    assert.notEqual(k1, k2);
    assert.equal(k1.includes(rawKey), false);
  });

  it("claims, detects in-progress race, returns finalized duplicate, and rolls back cleanly", async () => {
    const store = new Map();
    const fakeRedis = {
      async set(key, value, _ex, _ttl, nx) {
        if (nx === "NX" && store.has(key)) return null;
        store.set(key, value);
        return "OK";
      },
      async get(key) {
        return store.has(key) ? store.get(key) : null;
      },
      async del(key) {
        store.delete(key);
        return 1;
      }
    };

    const key = buildIdempotencyRedisKey("wf-1", "evt-1");

    // 1. First claim succeeds
    const c1 = await claimIdempotencyKey(fakeRedis, key, 60);
    assert.equal(c1.claimed, true);

    // 2. Concurrent delivery while IN_PROGRESS -> race guard
    const cRace = await claimIdempotencyKey(fakeRedis, key, 60);
    assert.equal(cRace.claimed, false);
    assert.equal(cRace.inProgress, true);

    // 3. Finalize stores execution record; duplicate returns original record
    await finalizeIdempotencyKey(fakeRedis, key, { executionId: "ex-1", status: "PENDING" }, 60);
    const cDup = await claimIdempotencyKey(fakeRedis, key, 60);
    assert.equal(cDup.claimed, false);
    assert.equal(cDup.inProgress, false);
    assert.deepEqual(cDup.record, { executionId: "ex-1", status: "PENDING" });

    // 4. Release allows safe retry
    await releaseIdempotencyKey(fakeRedis, key);
    const cRetry = await claimIdempotencyKey(fakeRedis, key, 60);
    assert.equal(cRetry.claimed, true);
  });
});

describe("action.send_email SMTP provider (P3-6)", () => {
  it("keeps provider 'mock' working with zero network calls", async () => {
    const res = await sendEmailNode.execute(
      {
        provider: "mock",
        to: "{{trigger.email}}",
        subject: "Hi {{trigger.name}}",
        body: "Welcome!"
      },
      { trigger: { email: "dev@example.com", name: "Riya" } }
    );
    assert.equal(res.success, true);
    assert.equal(res.provider, "mock");
    assert.match(res.messageId, /^mock_/);
    assert.equal(res.to, "dev@example.com");
    assert.equal(res.subject, "Hi Riya");
  });

  it("rejects provider 'smtp' without credentialId", () => {
    const parsed = sendEmailNode.configSchema.safeParse({
      provider: "smtp",
      to: "user@example.com",
      subject: "Test",
      body: "Body"
    });
    assert.equal(parsed.success, false);
    assert.match(parsed.error.issues[0].message, /credentialId is required/);
  });

  it("resolves SMTP credential via vault, interpolates email, and scrubs password on error", async () => {
    const fakePass = "super_secret_smtp_app_password";
    const { prisma } = await import("@orkiva/database");
    const { encryptSecretObject } = await import("../src/security/credentials-crypto.js");
    const { env } = await import("../src/config/env.js");
    const origFindFirst = prisma.credential.findFirst;
    const enc = encryptSecretObject(
      {
        host: "smtp.example.com",
        port: 587,
        secure: false,
        user: "mailer@example.com",
        pass: fakePass
      },
      env.credentialsEncryptionKey
    );

    prisma.credential.findFirst = async () => ({
      id: "11111111-1111-4111-8111-111111111111",
      name: "SMTP Cred",
      provider: "smtp",
      ...enc
    });

    try {
      let capturedTransportCfg;
      let capturedMail;
      let closed = false;

      const res = await sendEmailNode.execute(
        {
          provider: "smtp",
          credentialId: "11111111-1111-4111-8111-111111111111",
          to: "{{trigger.to}}",
          subject: "Order {{trigger.id}}",
          body: "Confirmed for {{trigger.name}}"
        },
        { trigger: { to: "buyer@example.com", id: "42", name: "Kiran" } },
        {
          organizationId: "22222222-2222-4222-8222-222222222222",
          transportFactory: (cfg) => {
            capturedTransportCfg = cfg;
            return {
              async sendMail(mail) {
                capturedMail = mail;
                return { messageId: "<msg-42@example.com>" };
              },
              close() {
                closed = true;
              }
            };
          }
        }
      );

      assert.equal(capturedTransportCfg.host, "smtp.example.com");
      assert.equal(capturedTransportCfg.port, 587);
      assert.equal(capturedTransportCfg.secure, false);
      assert.equal(capturedTransportCfg.auth.user, "mailer@example.com");
      assert.equal(capturedTransportCfg.auth.pass, fakePass);
      assert.deepEqual(capturedMail, {
        from: "mailer@example.com",
        to: "buyer@example.com",
        subject: "Order 42",
        text: "Confirmed for Kiran"
      });
      assert.equal(closed, true);
      assert.equal(res.success, true);
      assert.equal(res.provider, "smtp");
      assert.equal(res.messageId, "<msg-42@example.com>");
      assert.equal(JSON.stringify(res).includes(fakePass), false);

      // Verify password is scrubbed if SMTP transport throws
      await assert.rejects(
        () =>
          sendEmailNode.execute(
            {
              provider: "smtp",
              credentialId: "11111111-1111-4111-8111-111111111111",
              to: "buyer@example.com",
              subject: "Fail",
              body: "Test"
            },
            {},
            {
              organizationId: "22222222-2222-4222-8222-222222222222",
              transportFactory: () => ({
                async sendMail() {
                  throw new Error(`AUTH failed for password ${fakePass}`);
                },
                close() {}
              })
            }
          ),
        (err) => {
          assert.equal(err.message.includes(fakePass), false, "SMTP password leaked!");
          assert.match(err.message, /\[REDACTED\]/);
          return true;
        }
      );
    } finally {
      prisma.credential.findFirst = origFindFirst;
    }
  });
});

describe("editWorkflowWithAi (in-builder refinement)", () => {
  const existingCredId = "33333333-3333-4333-8333-333333333333";
  const baseDef = {
    schemaVersion: 1,
    name: "Lead Intake",
    triggerNodeId: "wh1",
    nodes: [
      {
        id: "wh1",
        type: "trigger.webhook",
        name: "Webhook",
        config: { secret: "whsec_live_never_send_to_llm" }
      },
      {
        id: "llm1",
        type: "action.llm",
        name: "Summarize",
        config: {
          provider: "groq",
          credentialId: existingCredId,
          prompt: "Summarize: {{trigger.body.message}}"
        }
      }
    ],
    edges: [{ id: "e1", source: "wh1", target: "llm1" }]
  };

  it("strips inline secrets while preserving credentialId references", () => {
    const clean = stripSecretsFromDefinition({
      ...baseDef,
      nodes: [
        baseDef.nodes[0],
        {
          ...baseDef.nodes[1],
          config: { ...baseDef.nodes[1].config, apiKey: "gsk_leak", pass: "pw123" }
        }
      ]
    });
    assert.equal(clean.nodes[0].config.secret, "[REDACTED]");
    assert.equal(clean.nodes[1].config.apiKey, "[REDACTED]");
    assert.equal(clean.nodes[1].config.pass, "[REDACTED]");
    assert.equal(clean.nodes[1].config.credentialId, existingCredId);
    // Original object untouched
    assert.equal(baseDef.nodes[0].config.secret, "whsec_live_never_send_to_llm");
  });

  it("returns validated edited definition + summary, preserving credentialId and redacting secrets from prompt", async () => {
    let sentPrompt = "";
    const result = await editWorkflowWithAi(
      {
        instruction: "Add a log step after Summarize",
        definition: baseDef,
        provider: "groq",
        credentialId: "11111111-1111-4111-8111-111111111111"
      },
      {
        organizationId: "22222222-2222-4222-8222-222222222222",
        llmCaller: async ({ prompt }) => {
          sentPrompt = prompt;
          return {
            provider: "groq",
            model: "qwen/qwen3.8-27b",
            text: JSON.stringify({
              summary: "Added a log step after Summarize.",
              definition: {
                schemaVersion: 1,
                name: "Lead Intake",
                triggerNodeId: "wh1",
                nodes: [
                  {
                    id: "wh1",
                    type: "trigger.webhook",
                    name: "Webhook",
                    config: { secret: "[REDACTED]" }
                  },
                  baseDef.nodes[1],
                  {
                    id: "log1",
                    type: "action.log",
                    name: "Log Summary",
                    config: { message: "{{steps.llm1.text}}" }
                  }
                ],
                edges: [
                  { id: "e1", source: "wh1", target: "llm1" },
                  { id: "e2", source: "llm1", target: "log1" }
                ]
              }
            })
          };
        }
      }
    );

    assert.equal(sentPrompt.includes("whsec_live_never_send_to_llm"), false, "Inline secret leaked to LLM prompt!");
    assert.match(sentPrompt, /\[REDACTED\]/);
    assert.equal(result.summary, "Added a log step after Summarize.");
    assert.equal(result.definition.nodes.length, 3);
    assert.equal(result.definition.nodes[1].config.credentialId, existingCredId);
  });

  it("rejects invalid/cyclic DAG returned by LLM with 422", async () => {
    await assert.rejects(
      () =>
        editWorkflowWithAi(
          {
            instruction: "Loop back to webhook",
            definition: baseDef,
            provider: "groq",
            credentialId: "11111111-1111-4111-8111-111111111111"
          },
          {
            organizationId: "22222222-2222-4222-8222-222222222222",
            llmCaller: async () => ({
              provider: "groq",
              model: "qwen/qwen3.8-27b",
              text: JSON.stringify({
                summary: "Created a loop",
                definition: {
                  ...baseDef,
                  edges: [
                    { id: "e1", source: "wh1", target: "llm1" },
                    { id: "e2", source: "llm1", target: "wh1" }
                  ]
                }
              })
            })
          }
        ),
      (err) => err instanceof WorkflowGenerationError && err.statusCode === 422
    );
  });
});

describe("logic.loop (For Each)", () => {
  it("iterates over array items exposing item alias and loop.index to child steps", async () => {
    const wf = {
      schemaVersion: 1,
      name: "Daily Row Emails",
      triggerNodeId: "t1",
      nodes: [
        { id: "t1", type: "trigger.manual", name: "Start", config: {} },
        {
          id: "loop1",
          type: "logic.loop",
          name: "For Each Row",
          config: { itemsPath: "trigger.rows", itemAlias: "row" }
        },
        {
          id: "mail1",
          type: "action.send_email",
          name: "Email Row",
          config: {
            provider: "mock",
            to: "{{row.email}}",
            subject: "Row #{{loop.index}}",
            body: "Hi {{row.name}}"
          }
        }
      ],
      edges: [
        { id: "e1", source: "t1", target: "loop1" },
        { id: "e2", source: "loop1", target: "mail1" }
      ]
    };

    const res = await executeWorkflow(wf, {
      rows: [
        { email: "a@example.com", name: "Alice" },
        { email: "b@example.com", name: "Bob" },
        { email: "c@example.com", name: "Carol" }
      ]
    });

    assert.equal(res.status, "COMPLETED");
    assert.equal(res.context.loop1.itemsCount, 3);
    assert.equal(res.context.loop1.completedCount, 3);
    assert.equal(res.context.loop1.itemAlias, "row");
    assert.equal(res.context.loop1.results[0].outputs.mail1.to, "a@example.com");
    assert.equal(res.context.loop1.results[0].outputs.mail1.subject, "Row #0");
    assert.equal(res.context.loop1.results[2].outputs.mail1.to, "c@example.com");
    assert.equal(res.context.loop1.results[2].outputs.mail1.body, "Hi Carol");
  });

  it("handles empty arrays cleanly with zero child runs", async () => {
    const wf = {
      schemaVersion: 1,
      name: "Empty Loop",
      triggerNodeId: "t1",
      nodes: [
        { id: "t1", type: "trigger.manual", name: "Start", config: {} },
        { id: "loop1", type: "logic.loop", name: "Loop", config: { itemsPath: "trigger.items" } },
        { id: "log1", type: "action.log", name: "Log", config: { message: "{{item.id}}" } }
      ],
      edges: [
        { id: "e1", source: "t1", target: "loop1" },
        { id: "e2", source: "loop1", target: "log1" }
      ]
    };

    const res = await executeWorkflow(wf, { items: [] });
    assert.equal(res.status, "COMPLETED");
    assert.equal(res.context.loop1.itemsCount, 0);
    assert.equal(res.context.loop1.completedCount, 0);
    assert.equal(res.executionLogs.some((l) => l.nodeId === "log1"), false);
  });

  it("rejects non-array itemsPath and enforces the 50-item safety cap", async () => {
    const base = {
      schemaVersion: 1,
      name: "Loop Guards",
      triggerNodeId: "t1",
      nodes: [
        { id: "t1", type: "trigger.manual", name: "Start", config: {} },
        { id: "loop1", type: "logic.loop", name: "Loop", config: { itemsPath: "trigger.items" } },
        { id: "log1", type: "action.log", name: "Log", config: { message: "hi" } }
      ],
      edges: [
        { id: "e1", source: "t1", target: "loop1" },
        { id: "e2", source: "loop1", target: "log1" }
      ]
    };

    const nonArray = await executeWorkflow(base, { items: "not-an-array" });
    assert.equal(nonArray.status, "FAILED");
    assert.match(nonArray.error, /must resolve to an array/);

    const tooMany = await executeWorkflow(base, {
      items: Array.from({ length: 51 }, (_, i) => ({ id: i }))
    });
    assert.equal(tooMany.status, "FAILED");
    assert.match(tooMany.error, /maximum allowed items \(50\)/);
  });

  it("AI mock generator chains schedule -> http_request -> logic.loop -> send_email", async () => {
    const draft = await generateWorkflowDraft({
      prompt: "fetch 10 rows daily and email each person",
      provider: "mock"
    });
    const types = draft.definition.nodes.map((n) => n.type);
    assert.deepEqual(types, [
      "trigger.schedule",
      "action.http_request",
      "logic.loop",
      "action.send_email"
    ]);
  });
});

describe("Admin Connector Registry & action.connector (Phase 1)", () => {
  it("transforms Google Sheets matrix values into objects safely", () => {
    assert.deepEqual(
      transformSheetsMatrixToObjects({
        values: [
          ["name", "email", "__proto__"],
          ["Alice", "a@example.com", "evil"],
          ["Bob"]
        ]
      }),
      [
        { name: "Alice", email: "a@example.com" },
        { name: "Bob", email: "" }
      ]
    );
    assert.deepEqual(transformSheetsMatrixToObjects({ values: [["only_header"]] }), []);
    assert.deepEqual(transformSheetsMatrixToObjects({}), []);
  });

  it("executes action.connector with {{config.*}} + bearer auth + sheets_matrix_to_objects", async () => {
    let capturedUrl;
    let capturedHeaders;
    const blueprint = {
      slug: "google_sheets_read",
      name: "Google Sheets Read",
      isActive: true,
      authType: "bearer",
      inputFields: [
        { key: "spreadsheetId", label: "Spreadsheet ID", required: true },
        { key: "range", label: "Range", required: true, defaultValue: "Sheet1!A1:B10" }
      ],
      requestTemplate: {
        method: "GET",
        url: "https://sheets.googleapis.com/v4/spreadsheets/{{config.spreadsheetId}}/values/{{config.range}}",
        headers: { Accept: "application/json" },
        query: { valueRenderOption: "FORMATTED_VALUE" }
      },
      responseTransform: "sheets_matrix_to_objects"
    };

    const secretToken = "ya29.super_secret_oauth_token";
    const result = await connectorNode.execute(
      {
        slug: "google_sheets_read",
        credentialId: "11111111-1111-4111-8111-111111111111",
        config: { spreadsheetId: "{{trigger.sheetId}}" },
        timeoutMs: 5000
      },
      { trigger: { sheetId: "sheet_123" } },
      {
        organizationId: "22222222-2222-4222-8222-222222222222",
        blueprintLoader: async () => blueprint,
        credentialLoader: async () => ({ data: { accessToken: secretToken } }),
        urlValidator: async (u) => new URL(u),
        fetchImpl: async (url, init) => {
          capturedUrl = url;
          capturedHeaders = init.headers;
          return {
            ok: true,
            status: 200,
            headers: { get: () => "application/json" },
            text: async () =>
              JSON.stringify({
                values: [
                  ["name", "email"],
                  ["Priya", "priya@example.com"]
                ]
              })
          };
        }
      }
    );

    assert.match(
      capturedUrl,
      /^https:\/\/sheets\.googleapis\.com\/v4\/spreadsheets\/sheet_123\/values\/Sheet1!A1:B10\?valueRenderOption=FORMATTED_VALUE$/
    );
    assert.equal(capturedHeaders.Authorization, `Bearer ${secretToken}`);
    assert.equal(result.ok, true);
    assert.deepEqual(result.body, [{ name: "Priya", email: "priya@example.com" }]);
    assert.equal(JSON.stringify(result).includes(secretToken), false);
  });

  it("interpolates {{vault.token}} in url/query/headers/bodyTemplate for authType 'none', 'http_bearer', and 'api_key', and scrubs secrets on errors", async () => {
    const secretToken = "123456789:AAFakeTelegramBotToken_DoNotLeak999";
    const orgId = "22222222-2222-4222-8222-222222222222";
    const credId = "11111111-1111-4111-8111-111111111111";

    const makeBlueprint = (authType) => ({
      slug: "telegram-send-message",
      name: "Telegram – Send Message",
      isActive: true,
      authType,
      inputFields: [
        { key: "chatId", label: "Chat ID", required: true },
        { key: "text", label: "Post Content", required: true }
      ],
      requestTemplate: {
        method: "POST",
        url: "https://api.telegram.org/bot{{vault.token}}/sendMessage",
        headers: {
          "Content-Type": "application/json",
          "X-Trace-Bot": "tg-{{vault.token}}"
        },
        query: { debugToken: "{{vault.token}}" },
        bodyTemplate: {
          chat_id: "{{config.chatId}}",
          text: "{{config.text}}",
          parse_mode: "HTML"
        }
      },
      responseTransform: "json"
    });

    // 1. authType: "none" with credentialId still loads vault once and interpolates {{vault.token}}
    let credCalls = 0;
    let capturedUrl;
    let capturedHeaders;
    let capturedBody;
    const noneRes = await connectorNode.execute(
      {
        slug: "telegram-send-message",
        credentialId: credId,
        config: { chatId: "@my_daily_posts9", text: "{{item.content}}" },
        timeoutMs: 5000
      },
      { item: { content: "Hello Telegram!" } },
      {
        organizationId: orgId,
        blueprintLoader: async () => makeBlueprint("none"),
        credentialLoader: async () => {
          credCalls++;
          return { data: { token: secretToken } };
        },
        urlValidator: async (u) => new URL(u),
        fetchImpl: async (url, init) => {
          capturedUrl = url;
          capturedHeaders = init.headers;
          capturedBody = JSON.parse(init.body);
          return {
            ok: true,
            status: 200,
            headers: { get: () => "application/json" },
            text: async () => JSON.stringify({ ok: true, result: { message_id: 42 } })
          };
        }
      }
    );

    assert.equal(credCalls, 1);
    assert.equal(
      capturedUrl,
      `https://api.telegram.org/bot${secretToken}/sendMessage?debugToken=${encodeURIComponent(secretToken)}`
    );
    assert.equal(capturedHeaders["X-Trace-Bot"], `tg-${secretToken}`);
    assert.equal(capturedHeaders.Authorization, undefined);
    assert.deepEqual(capturedBody, {
      chat_id: "@my_daily_posts9",
      text: "Hello Telegram!",
      parse_mode: "HTML"
    });
    assert.equal(noneRes.ok, true);

    // 2. authType: "http_bearer" normalizes to Bearer header AND still exposes {{vault.token}}
    let bearerCalls = 0;
    let bearerUrl;
    let bearerHeaders;
    await connectorNode.execute(
      {
        slug: "telegram-send-message",
        credentialId: credId,
        config: { chatId: "@my_daily_posts9", text: "Hi" },
        timeoutMs: 5000
      },
      {},
      {
        organizationId: orgId,
        blueprintLoader: async () => makeBlueprint("http_bearer"),
        credentialLoader: async () => {
          bearerCalls++;
          return { data: { token: secretToken } };
        },
        urlValidator: async (u) => new URL(u),
        fetchImpl: async (url, init) => {
          bearerUrl = url;
          bearerHeaders = init.headers;
          return {
            ok: true,
            status: 200,
            headers: { get: () => "application/json" },
            text: async () => JSON.stringify({ ok: true })
          };
        }
      }
    );
    assert.equal(bearerCalls, 1);
    assert.match(bearerUrl, new RegExp(`/bot${secretToken}/sendMessage`));
    assert.equal(bearerHeaders.Authorization, `Bearer ${secretToken}`);

    // 3. authType: "api_key" (current DB blueprint) interpolates {{vault.token}} cleanly
    let apiKeyUrl;
    await connectorNode.execute(
      {
        slug: "telegram-send-message",
        credentialId: credId,
        config: { chatId: "@my_daily_posts9", text: "Hi" },
        timeoutMs: 5000
      },
      {},
      {
        organizationId: orgId,
        blueprintLoader: async () => makeBlueprint("api_key"),
        credentialLoader: async () => ({ data: { token: secretToken } }),
        urlValidator: async (u) => new URL(u),
        fetchImpl: async (url) => {
          apiKeyUrl = url;
          return {
            ok: true,
            status: 200,
            headers: { get: () => "application/json" },
            text: async () => JSON.stringify({ ok: true })
          };
        }
      }
    );
    assert.match(apiKeyUrl, new RegExp(`/bot${secretToken}/sendMessage`));

    // 4. Scrubs raw bot token on HTTP error response, fetch throw, and URL validation error
    await assert.rejects(
      () =>
        connectorNode.execute(
          {
            slug: "telegram-send-message",
            credentialId: credId,
            config: { chatId: "@my_daily_posts9", text: "Hi" },
            timeoutMs: 5000
          },
          {},
          {
            organizationId: orgId,
            blueprintLoader: async () => makeBlueprint("none"),
            credentialLoader: async () => ({ data: { token: secretToken } }),
            urlValidator: async (u) => new URL(u),
            fetchImpl: async () => ({
              ok: false,
              status: 404,
              headers: { get: () => "application/json" },
              text: async () => `{"ok":false,"description":"Not Found for ${secretToken}"}`
            })
          }
        ),
      (err) => {
        assert.equal(err.message.includes(secretToken), false);
        assert.match(err.message, /\[REDACTED\]/);
        return true;
      }
    );

    await assert.rejects(
      () =>
        connectorNode.execute(
          {
            slug: "telegram-send-message",
            credentialId: credId,
            config: { chatId: "@my_daily_posts9", text: "Hi" },
            timeoutMs: 5000
          },
          {},
          {
            organizationId: orgId,
            blueprintLoader: async () => makeBlueprint("http_bearer"),
            credentialLoader: async () => ({ data: { token: secretToken } }),
            urlValidator: async (u) => {
              throw new Error(`Invalid HTTP URL: ${u}`);
            },
            fetchImpl: async () => {
              throw new Error("should not reach fetch");
            }
          }
        ),
      (err) => {
        assert.equal(err.message.includes(secretToken), false);
        assert.match(err.message, /\[REDACTED\]/);
        return true;
      }
    );

    await assert.rejects(
      () =>
        connectorNode.execute(
          {
            slug: "telegram-send-message",
            credentialId: credId,
            config: { chatId: "@my_daily_posts9", text: "Hi" },
            timeoutMs: 5000
          },
          {},
          {
            organizationId: orgId,
            blueprintLoader: async () => makeBlueprint("none"),
            credentialLoader: async () => ({ data: { token: secretToken } }),
            urlValidator: async (u) => new URL(u),
            fetchImpl: async (url) => {
              throw new Error(`Network failure calling ${url}`);
            }
          }
        ),
      (err) => {
        assert.equal(err.message.includes(secretToken), false);
        assert.match(err.message, /\[REDACTED\]/);
        return true;
      }
    );

    // 5. Missing organizationId with credentialId and authType "none" throws clearly
    await assert.rejects(
      () =>
        connectorNode.execute(
          {
            slug: "telegram-send-message",
            credentialId: credId,
            config: { chatId: "@my_daily_posts9", text: "Hi" },
            timeoutMs: 5000
          },
          {},
          {
            blueprintLoader: async () => makeBlueprint("none"),
            credentialLoader: async () => ({ data: { token: secretToken } }),
            urlValidator: async (u) => new URL(u)
          }
        ),
      /Organization context is required/
    );
  });

  it("validates all built-in connector templates, URL drafts, dry-run secret redaction, and context-aware connector chips", async () => {
    const {
      CONNECTOR_TEMPLATES,
      templateToConnectorForm,
      validateConnectorUrlDraft,
      scrubSecretsFromPreview
    } = await import("../../../apps/web/src/lib/connector-templates.js");
    const {
      buildConnectorPayload,
      buildVariableChips
    } = await import("../../../apps/web/src/lib/workflow-ui.js");
    const { connectorBlueprintSchema } = await import("@orkiva/shared-contracts");
    const { previewConnectorExecution } = await import("../src/nodes/connector.node.js");

    // 1. All required templates exist, prefill cleanly, and satisfy connectorBlueprintSchema
    const slugs = CONNECTOR_TEMPLATES.map((t) => t.slug);
    assert.ok(slugs.includes("telegram-send-message"));
    assert.ok(slugs.includes("whatsapp-send-message"));
    assert.ok(slugs.includes("discord-send-message"));
    assert.ok(slugs.includes("slack-send-message"));
    assert.ok(slugs.includes("custom_rest_action"));

    for (const tpl of CONNECTOR_TEMPLATES) {
      const form = templateToConnectorForm(tpl);
      const payload = buildConnectorPayload(form);
      const validated = connectorBlueprintSchema.parse(payload);
      assert.equal(validated.slug, tpl.slug);
      assert.ok(tpl.setupGuide?.steps?.length >= 3, `${tpl.slug} missing setup steps`);
      assert.ok(tpl.setupGuide?.securityReminder, `${tpl.slug} missing rotation reminder`);
      assert.ok(tpl.vaultKey, `${tpl.slug} missing vaultKey`);

      const check = validateConnectorUrlDraft({
        url: form.url,
        authType: form.authType,
        headers: form.headers,
        query: form.query,
        bodyTemplate: form.bodyTemplate,
        inputFields: form.inputFields,
        expectedVaultKeys: tpl.vaultKeys
      });
      assert.equal(check.valid, true, `${tpl.slug} URL invalid: ${check.errors.join("; ")}`);
      assert.equal(check.warnings.length, 0, `${tpl.slug} unexpected warnings: ${check.warnings.join("; ")}`);
    }

    // 2. URL validator blocks Markdown link syntax, unmatched braces, and internal hosts
    const mdCheck = validateConnectorUrlDraft({
      url: "[https://api.telegram.org/bot{{vault.token}}/sendMessage](https://api.telegram.org/bot{{vault.token}}/sendMessage)",
      authType: "none"
    });
    assert.equal(mdCheck.valid, false);
    assert.match(mdCheck.errors.join(" "), /Markdown link syntax/i);

    const angleCheck = validateConnectorUrlDraft({
      url: "<https://api.telegram.org/bot{{vault.token}}/sendMessage>",
      authType: "none"
    });
    assert.equal(angleCheck.valid, false);

    const braceCheck = validateConnectorUrlDraft({
      url: "https://api.telegram.org/bot{{vault.token}/sendMessage",
      authType: "none"
    });
    assert.equal(braceCheck.valid, false);

    const localCheck = validateConnectorUrlDraft({
      url: "http://127.0.0.1:8080/hook",
      authType: "none"
    });
    assert.equal(localCheck.valid, false);

    // Warns on missing {{vault.*}} and {{config.*}}
    const warnCheck = validateConnectorUrlDraft({
      url: "https://api.example.com/notify",
      authType: "none",
      inputFields: [{ key: "text", label: "Text", required: true }]
    });
    assert.equal(warnCheck.valid, true);
    assert.match(warnCheck.warnings.join(" "), /vault/i);
    assert.match(warnCheck.warnings.join(" "), /config/i);

    // 3. Preview secret redaction scrubs raw and URL-encoded tokens recursively
    const rawSecret = "123456789:AA/Secret+Token=999";
    const scrubbed = scrubSecretsFromPreview(
      {
        url: `https://api.telegram.org/bot${encodeURIComponent(rawSecret)}/sendMessage`,
        headers: { Authorization: `Bearer ${rawSecret}` },
        nested: { note: `token=${rawSecret}` }
      },
      [rawSecret]
    );
    assert.equal(JSON.stringify(scrubbed).includes(rawSecret), false);
    assert.equal(JSON.stringify(scrubbed).includes(encodeURIComponent(rawSecret)), false);
    assert.match(scrubbed.url, /\[REDACTED\]/);
    assert.equal(scrubbed.headers.Authorization, "Bearer [REDACTED]");

    // 4. previewConnectorExecution redacts ALL vault secrets and reports runtime placeholders
    const discordTpl = CONNECTOR_TEMPLATES.find((t) => t.slug === "discord-send-message");
    const dryRun = await previewConnectorExecution(
      {
        slug: discordTpl.slug,
        credentialId: "11111111-1111-4111-8111-111111111111",
        config: { content: "{{item.content}}", username: "Orkiva Bot" }
      },
      {},
      {
        organizationId: "22222222-2222-4222-8222-222222222222",
        blueprintLoader: async () => discordTpl,
        credentialLoader: async () => ({
          data: { webhookId: "998877665544332211", token: "super_secret_discord_tok" }
        }),
        urlValidator: async (u) => new URL(u)
      }
    );
    assert.equal(dryRun.dryRun, true);
    assert.equal(dryRun.url, "https://discord.com/api/webhooks/[REDACTED]/[REDACTED]");
    assert.equal(JSON.stringify(dryRun).includes("super_secret_discord_tok"), false);
    assert.equal(JSON.stringify(dryRun).includes("998877665544332211"), false);
    assert.ok(dryRun.warnings.some((w) => w.includes("item.content")));

    // 5. Context-aware chips for action.connector hide stale webhook chips on schedule flows
    const scheduleNodes = [
      { id: "t1", data: { nodeType: "trigger.schedule", name: "Daily", config: {} } },
      { id: "s1", data: { nodeType: "action.connector", name: "Sheets", config: { slug: "google-sheets-get-rows" } } },
      { id: "c1", data: { nodeType: "action.connector", name: "Telegram", config: { slug: "telegram-send-message" } } }
    ];
    const scheduleEdges = [
      { id: "e1", source: "t1", target: "s1" },
      { id: "e2", source: "s1", target: "c1" }
    ];
    const scheduleChips = buildVariableChips(scheduleNodes, "c1", scheduleEdges, []);
    assert.deepEqual(scheduleChips.map((c) => c.token), ["{{steps.s1.body}}"]);

    // Inside a loop referencing item.status and item.content: returns only relevant item chips
    const loopNodes = [
      { id: "t1", data: { nodeType: "trigger.schedule", name: "Daily", config: {} } },
      { id: "s1", data: { nodeType: "action.connector", name: "Sheets", config: { slug: "google-sheets-get-rows" } } },
      { id: "l1", data: { nodeType: "logic.loop", name: "Loop", config: { itemsPath: "steps.s1.body", itemAlias: "item" } } },
      { id: "if1", data: { nodeType: "condition.if", name: "Check", config: { condition: { type: "rule", field: "item.status", comparison: "EQUALS", value: "PENDING" } } } },
      { id: "tg1", data: { nodeType: "action.connector", name: "Telegram", config: { slug: "telegram-send-message", config: { text: "{{item.content}}" } } } }
    ];
    const loopEdges = [
      { id: "e1", source: "t1", target: "s1" },
      { id: "e2", source: "s1", target: "l1" },
      { id: "e3", source: "l1", target: "if1" },
      { id: "e4", source: "if1", target: "tg1" }
    ];
    const tgChips = buildVariableChips(loopNodes, "tg1", loopEdges, []);
    assert.deepEqual(tgChips.map((c) => c.token), [
      "{{item.status}}",
      "{{item.content}}",
      "{{loop.index}}"
    ]);
  });

  it("sends Basic auth + form-urlencoded body for twilio-whatsapp-send and redacts Authorization, accountSid, and authToken", async () => {
    const { previewConnectorExecution } = await import("../src/nodes/connector.node.js");
    const { sanitizeForStepLog } = await import("../src/engine/workflow-executor.js");

    const accountSid = "AC00000000000000000000000000001234";
    const authToken = "fake_twilio_auth_token_secret_5678";
    const expectedBasic = `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString("base64")}`;
    const orgId = "22222222-2222-4222-8222-222222222222";
    const credId = "11111111-1111-4111-8111-111111111111";

    const twilioBlueprint = {
      slug: "twilio-whatsapp-send",
      name: "Twilio WhatsApp",
      isActive: true,
      authType: "none",
      inputFields: [
        { key: "To", label: "Recipient WhatsApp", type: "string", required: true },
        { key: "From", label: "Sandbox Number", type: "string", required: true, defaultValue: "whatsapp:+14155238886" },
        { key: "Body", label: "Message Body", type: "string", required: true }
      ],
      requestTemplate: {
        method: "POST",
        url: "https://api.twilio.com/2010-04-01/Accounts/{{vault.accountSid}}/Messages.json",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded"
        },
        query: {},
        bodyTemplate: {
          To: "{{config.To}}",
          Body: "{{config.Body}}",
          From: "{{config.From}}"
        }
      },
      responseTransform: "json"
    };

    // 1. Outbound execution sets Authorization: Basic ... and URLSearchParams body
    let capturedUrl = "";
    let capturedHeaders = {};
    let capturedBody = "";

    const res = await connectorNode.execute(
      {
        slug: "twilio-whatsapp-send",
        credentialId: credId,
        config: {
          To: "whatsapp:+919876543210",
          Body: "Hello from Orkiva & Twilio!"
        },
        timeoutMs: 5000
      },
      {},
      {
        organizationId: orgId,
        blueprintLoader: async () => twilioBlueprint,
        credentialLoader: async () => ({ data: { accountSid, authToken } }),
        urlValidator: async (u) => new URL(u),
        fetchImpl: async (url, init) => {
          capturedUrl = url;
          capturedHeaders = init.headers;
          capturedBody = init.body;
          return {
            ok: true,
            status: 201,
            headers: { get: () => "application/json" },
            text: async () =>
              JSON.stringify({
                sid: "SM123456",
                account_sid: accountSid,
                status: "queued"
              })
          };
        }
      }
    );

    assert.equal(
      capturedUrl,
      `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`
    );
    assert.equal(capturedHeaders.Authorization, expectedBasic);
    assert.equal(capturedHeaders["Content-Type"], "application/x-www-form-urlencoded");
    const parsedParams = new URLSearchParams(capturedBody);
    assert.equal(parsedParams.get("From"), "whatsapp:+14155238886");
    assert.equal(parsedParams.get("To"), "whatsapp:+919876543210");
    assert.equal(parsedParams.get("Body"), "Hello from Orkiva & Twilio!");
    assert.equal(res.ok, true);
    assert.equal(res.body.account_sid, "[REDACTED]");
    assert.equal(JSON.stringify(res).includes(accountSid), false);
    assert.equal(JSON.stringify(res).includes(authToken), false);

    // 2. Also attaches Basic auth for any connector whose Vault has accountSid + authToken
    let genericAuthHeader = "";
    await connectorNode.execute(
      {
        slug: "custom-twilio-status",
        credentialId: credId,
        config: {},
        timeoutMs: 5000
      },
      {},
      {
        organizationId: orgId,
        blueprintLoader: async () => ({
          slug: "custom-twilio-status",
          isActive: true,
          authType: "none",
          inputFields: [],
          requestTemplate: {
            method: "GET",
            url: "https://api.twilio.com/2010-04-01/Accounts/{{vault.accountSid}}.json",
            headers: {},
            query: {}
          },
          responseTransform: "json"
        }),
        credentialLoader: async () => ({ data: { accountSid, authToken } }),
        urlValidator: async (u) => new URL(u),
        fetchImpl: async (_url, init) => {
          genericAuthHeader = init.headers.Authorization;
          return {
            ok: true,
            status: 200,
            headers: { get: () => "application/json" },
            text: async () => JSON.stringify({ ok: true })
          };
        }
      }
    );
    assert.equal(genericAuthHeader, expectedBasic);

    // 3. Respects explicitly provided Authorization header
    let preservedAuth = "";
    await connectorNode.execute(
      {
        slug: "twilio-whatsapp-send",
        credentialId: credId,
        config: { To: "whatsapp:+919876543210", Body: "Test" },
        timeoutMs: 5000
      },
      {},
      {
        organizationId: orgId,
        blueprintLoader: async () => ({
          ...twilioBlueprint,
          requestTemplate: {
            ...twilioBlueprint.requestTemplate,
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              Authorization: "Basic CUSTOM_OVERRIDE"
            }
          }
        }),
        credentialLoader: async () => ({ data: { accountSid, authToken } }),
        urlValidator: async (u) => new URL(u),
        fetchImpl: async (_url, init) => {
          preservedAuth = init.headers.Authorization;
          return {
            ok: true,
            status: 200,
            headers: { get: () => "application/json" },
            text: async () => JSON.stringify({ ok: true })
          };
        }
      }
    );
    assert.equal(preservedAuth, "Basic CUSTOM_OVERRIDE");

    // 4. Dry-run preview masks Authorization, accountSid, and authToken and shows encoded form body
    const dryRun = await previewConnectorExecution(
      {
        slug: "twilio-whatsapp-send",
        credentialId: credId,
        config: { To: "whatsapp:+919876543210", Body: "Dry run check" }
      },
      {},
      {
        organizationId: orgId,
        blueprintLoader: async () => twilioBlueprint,
        credentialLoader: async () => ({ data: { accountSid, authToken } }),
        urlValidator: async (u) => new URL(u)
      }
    );
    assert.equal(dryRun.url, "https://api.twilio.com/2010-04-01/Accounts/[REDACTED]/Messages.json");
    assert.equal(dryRun.headers.Authorization, "[REDACTED]");
    assert.equal(
      dryRun.body,
      "To=whatsapp%3A%2B919876543210&Body=Dry+run+check&From=whatsapp%3A%2B14155238886"
    );
    assert.equal(JSON.stringify(dryRun).includes(accountSid), false);
    assert.equal(JSON.stringify(dryRun).includes(authToken), false);
    assert.equal(JSON.stringify(dryRun).includes(expectedBasic), false);

    // 5. Error snippet redacts accountSid, authToken, and base64 Basic credential
    await assert.rejects(
      () =>
        connectorNode.execute(
          {
            slug: "twilio-whatsapp-send",
            credentialId: credId,
            config: { To: "whatsapp:+919876543210", Body: "Hi" },
            timeoutMs: 5000
          },
          {},
          {
            organizationId: orgId,
            blueprintLoader: async () => twilioBlueprint,
            credentialLoader: async () => ({ data: { accountSid, authToken } }),
            urlValidator: async (u) => new URL(u),
            fetchImpl: async () => ({
              ok: false,
              status: 401,
              headers: { get: () => "application/json" },
              text: async () =>
                `{"message":"Auth failed for ${accountSid} / ${authToken} (${expectedBasic})"}`
            })
          }
        ),
      (err) => {
        assert.equal(err.message.includes(accountSid), false);
        assert.equal(err.message.includes(authToken), false);
        assert.equal(err.message.includes(expectedBasic), false);
        assert.match(err.message, /\[REDACTED\]/);
        return true;
      }
    );

    // 6. Step log sanitizer masks Authorization, accountSid, account_sid, and authToken
    const sanitized = sanitizeForStepLog({
      headers: { Authorization: expectedBasic },
      accountSid,
      account_sid: accountSid,
      authToken
    });
    assert.equal(sanitized.headers.Authorization, "[REDACTED]");
    assert.equal(sanitized.accountSid, "[REDACTED]");
    assert.equal(sanitized.account_sid, "[REDACTED]");
    assert.equal(sanitized.authToken, "[REDACTED]");
  });

  it("supports authType 'http_basic' (username/password & accountSid/authToken) and bodyEncoding 'form_urlencoded'", async () => {
    const { previewConnectorExecution } = await import("../src/nodes/connector.node.js");
    const { sanitizeForStepLog } = await import("../src/engine/workflow-executor.js");
    const { buildConnectorPayload } = await import("../../../apps/web/src/lib/workflow-ui.js");

    const orgId = "22222222-2222-4222-8222-222222222222";
    const credId = "11111111-1111-4111-8111-111111111111";
    const user = "api_user_demo";
    const pass = "super_secret_basic_pass";
    const expectedUserPassBasic = `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;

    const basicBlueprint = {
      slug: "generic-basic-form",
      name: "Generic Basic Form",
      isActive: true,
      authType: "http_basic",
      inputFields: [
        { key: "to", label: "To", type: "string", required: true },
        { key: "message", label: "Message", type: "string", required: true }
      ],
      requestTemplate: {
        method: "POST",
        url: "https://api.example.com/v1/send",
        headers: {},
        query: {},
        bodyEncoding: "form_urlencoded",
        bodyTemplate: {
          to: "{{config.to}}",
          message: "{{config.message}}"
        }
      },
      responseTransform: "json"
    };

    // 1. username/password + bodyEncoding: form_urlencoded auto-sets Content-Type & encodes body
    let capturedHeaders = {};
    let capturedBody = "";
    const execRes = await connectorNode.execute(
      {
        slug: "generic-basic-form",
        credentialId: credId,
        config: { to: "+919999000011", message: "Hello & Welcome!" },
        timeoutMs: 5000
      },
      {},
      {
        organizationId: orgId,
        blueprintLoader: async () => basicBlueprint,
        credentialLoader: async () => ({ data: { username: user, password: pass } }),
        urlValidator: async (u) => new URL(u),
        fetchImpl: async (_url, init) => {
          capturedHeaders = init.headers;
          capturedBody = init.body;
          return {
            ok: true,
            status: 200,
            headers: { get: () => "application/json" },
            text: async () => JSON.stringify({ ok: true, password: pass })
          };
        }
      }
    );

    assert.equal(capturedHeaders.Authorization, expectedUserPassBasic);
    assert.equal(capturedHeaders["Content-Type"], "application/x-www-form-urlencoded");
    assert.equal(capturedBody, "to=%2B919999000011&message=Hello+%26+Welcome%21");
    assert.equal(execRes.body.password, "[REDACTED]");
    assert.equal(JSON.stringify(execRes).includes(pass), false);

    // 2. http_basic also supports accountSid/authToken fallback
    const sid = "AC_BASIC_TEST_SID_001";
    const tok = "twilio_basic_auth_token_002";
    const expectedSidTokBasic = `Basic ${Buffer.from(`${sid}:${tok}`).toString("base64")}`;
    let sidTokAuthHeader = "";
    await connectorNode.execute(
      {
        slug: "generic-basic-form",
        credentialId: credId,
        config: { to: "+919999000011", message: "Hi" },
        timeoutMs: 5000
      },
      {},
      {
        organizationId: orgId,
        blueprintLoader: async () => ({
          ...basicBlueprint,
          requestTemplate: {
            ...basicBlueprint.requestTemplate,
            bodyTemplate: "to={{config.to}}&message={{config.message}}"
          }
        }),
        credentialLoader: async () => ({ data: { accountSid: sid, authToken: tok } }),
        urlValidator: async (u) => new URL(u),
        fetchImpl: async (_url, init) => {
          sidTokAuthHeader = init.headers.Authorization;
          return {
            ok: true,
            status: 200,
            headers: { get: () => "application/json" },
            text: async () => JSON.stringify({ ok: true })
          };
        }
      }
    );
    assert.equal(sidTokAuthHeader, expectedSidTokBasic);

    // 3. Dry-run preview masks Authorization & password
    const dryRun = await previewConnectorExecution(
      {
        slug: "generic-basic-form",
        credentialId: credId,
        config: { to: "+919999000011", message: "Preview" }
      },
      {},
      {
        organizationId: orgId,
        blueprintLoader: async () => basicBlueprint,
        credentialLoader: async () => ({ data: { username: user, password: pass } }),
        urlValidator: async (u) => new URL(u)
      }
    );
    assert.equal(dryRun.headers.Authorization, "[REDACTED]");
    assert.equal(dryRun.headers["Content-Type"], "application/x-www-form-urlencoded");
    assert.equal(dryRun.body, "to=%2B919999000011&message=Preview");
    assert.equal(JSON.stringify(dryRun).includes(pass), false);

    // 4. Missing credentials on http_basic throws clear error
    await assert.rejects(
      () =>
        connectorNode.execute(
          {
            slug: "generic-basic-form",
            credentialId: credId,
            config: { to: "+919999000011", message: "Hi" },
            timeoutMs: 5000
          },
          {},
          {
            organizationId: orgId,
            blueprintLoader: async () => basicBlueprint,
            credentialLoader: async () => ({ data: { token: "wrong-shape" } }),
            urlValidator: async (u) => new URL(u)
          }
        ),
      /username\/password/i
    );

    // 5. buildConnectorPayload accepts key=value&... or JSON for form_urlencoded and syncs Content-Type
    const kvPayload = buildConnectorPayload({
      name: "Form Connector",
      method: "POST",
      url: "https://api.example.com/form",
      authType: "http_basic",
      bodyEncoding: "form_urlencoded",
      bodyTemplate: "From={{config.From}}&To={{config.To}}"
    });
    assert.equal(kvPayload.requestTemplate.bodyEncoding, "form_urlencoded");
    assert.equal(
      kvPayload.requestTemplate.headers["Content-Type"],
      "application/x-www-form-urlencoded"
    );
    assert.equal(kvPayload.requestTemplate.bodyTemplate, "From={{config.From}}&To={{config.To}}");

    const jsonFormPayload = buildConnectorPayload({
      name: "Form JSON Connector",
      method: "POST",
      url: "https://api.example.com/form",
      authType: "http_basic",
      bodyEncoding: "form_urlencoded",
      bodyTemplate: '{"From":"{{config.From}}","To":"{{config.To}}"}'
    });
    assert.deepEqual(jsonFormPayload.requestTemplate.bodyTemplate, {
      From: "{{config.From}}",
      To: "{{config.To}}"
    });

    assert.throws(
      () =>
        buildConnectorPayload({
          name: "Strict JSON Connector",
          method: "POST",
          url: "https://api.example.com/json",
          bodyEncoding: "json",
          bodyTemplate: "From=1&To=2"
        }),
      /valid JSON/
    );

    // 6. sanitizeForStepLog masks password alongside authToken/accountSid/Authorization
    const logClean = sanitizeForStepLog({
      Authorization: expectedUserPassBasic,
      password: pass,
      authToken: tok,
      accountSid: sid,
      account_sid: sid
    });
    assert.equal(logClean.Authorization, "[REDACTED]");
    assert.equal(logClean.password, "[REDACTED]");
    assert.equal(logClean.authToken, "[REDACTED]");
    assert.equal(logClean.accountSid, "[REDACTED]");
    assert.equal(logClean.account_sid, "[REDACTED]");
  });

  it("enforces OWNER/ADMIN RBAC guard for admin connector routes", async () => {
    const { prisma } = await import("@orkiva/database");
    const origFindUnique = prisma.organizationMember.findUnique;
    const middleware = authorizeOrganization("OWNER", "ADMIN");

    const invoke = (role) =>
      new Promise((resolve) => {
        prisma.organizationMember.findUnique = async () => ({ role });
        const req = {
          headers: { "x-organization-id": "22222222-2222-4222-8222-222222222222" },
          user: { id: "11111111-1111-4111-8111-111111111111" }
        };
        const res = {
          statusCode: 200,
          status(code) {
            this.statusCode = code;
            return this;
          },
          json(body) {
            resolve({ status: this.statusCode, body });
          }
        };
        middleware(req, res, () => resolve({ status: 200, allowed: true }));
      });

    try {
      assert.equal((await invoke("MEMBER")).status, 403);
      assert.equal((await invoke("VIEWER")).status, 403);
      assert.equal((await invoke("ADMIN")).allowed, true);
      assert.equal((await invoke("OWNER")).allowed, true);
    } finally {
      prisma.organizationMember.findUnique = origFindUnique;
    }
  });

  it("injects concise active connector summaries and enforces maxTokens: 900 in Groq generator", async () => {
    const summary = formatConnectorCatalogSummary([
      {
        slug: "google_sheets_read",
        name: "Google Sheets",
        isActive: true,
        inputFields: [{ key: "spreadsheetId", required: true }, { key: "note", required: false }]
      },
      { slug: "disabled_one", name: "Hidden", isActive: false, inputFields: [] }
    ]);
    assert.match(summary, /google_sheets_read \(Google Sheets\) req:\[spreadsheetId\]/);
    assert.equal(summary.includes("disabled_one"), false);

    let capturedMaxTokens;
    let capturedSystemPrompt;
    await generateWorkflowDraft(
      {
        prompt: "Read rows from Google Sheets",
        provider: "groq",
        credentialId: "11111111-1111-4111-8111-111111111111"
      },
      {
        organizationId: "22222222-2222-4222-8222-222222222222",
        connectorLoader: async () => [
          {
            slug: "google_sheets_read",
            name: "Google Sheets",
            isActive: true,
            inputFields: [{ key: "spreadsheetId", required: true }]
          }
        ],
        llmCaller: async (args) => {
          capturedMaxTokens = args.maxTokens;
          capturedSystemPrompt = args.systemPrompt;
          return {
            provider: "groq",
            model: "qwen/qwen3.8-27b",
            text: JSON.stringify({
              name: "Read Sheet",
              definition: {
                schemaVersion: 1,
                name: "Read Sheet",
                triggerNodeId: "t1",
                nodes: [
                  { id: "t1", type: "trigger.manual", name: "Start", config: {} },
                  {
                    id: "c1",
                    type: "action.connector",
                    name: "Read Sheet",
                    config: { slug: "google_sheets_read", config: { spreadsheetId: "abc" } }
                  }
                ],
                edges: [{ id: "e1", source: "t1", target: "c1" }]
              }
            })
          };
        }
      }
    );

    assert.equal(capturedMaxTokens, GENERATOR_MAX_TOKENS);
    assert.equal(capturedMaxTokens, 900);
    assert.match(capturedSystemPrompt, /google_sheets_read/);
  });

  it("builds valid ConnectorBlueprint payloads via Admin UI helpers", async () => {
    const {
      slugifyConnectorName,
      kvRowsToObject,
      buildConnectorPayload
    } = await import("../../../apps/web/src/lib/workflow-ui.js");

    assert.equal(slugifyConnectorName("Google Sheets Read!"), "google_sheets_read");
    assert.deepEqual(
      kvRowsToObject([
        { key: "Accept", value: "application/json" },
        { key: "   ", value: "ignored" }
      ]),
      { Accept: "application/json" }
    );

    const payload = buildConnectorPayload({
      name: "My CRM Sync",
      slug: "",
      description: "Pushes a contact",
      category: "action",
      authType: "api_key",
      isActive: true,
      inputFields: [
        { key: "count", label: "Count", type: "number", required: true, defaultValue: "10" },
        { key: "active", label: "Active", type: "boolean", required: false, defaultValue: "true" }
      ],
      method: "POST",
      url: "https://api.example.com/contacts",
      headers: [{ key: "Accept", value: "application/json" }],
      query: [],
      bodyTemplate: '{"email":"{{config.email}}"}',
      responseTransform: "json"
    });

    assert.equal(payload.slug, "my_crm_sync");
    assert.equal(payload.inputFields[0].defaultValue, 10);
    assert.equal(payload.inputFields[1].defaultValue, true);
    assert.deepEqual(payload.requestTemplate.bodyTemplate, { email: "{{config.email}}" });

    assert.throws(
      () =>
        buildConnectorPayload({
          name: "Bad Body",
          method: "POST",
          url: "https://api.example.com",
          bodyTemplate: "{not-json"
        }),
      /valid JSON/
    );
  });

  it("seeds google-sheets-get-rows idempotently and produces outreach row objects with maxRows cap", async () => {
    const {
      GOOGLE_SHEETS_GET_ROWS_BLUEPRINT,
      seedGoogleSheetsBlueprint
    } = await import("../src/connectors/seed-google-sheets.js");

    // 1. Idempotent upsert across repeated seed runs
    const store = new Map();
    const fakePrisma = {
      connectorBlueprint: {
        async upsert({ where, create, update }) {
          if (store.has(where.slug)) {
            const updated = { ...store.get(where.slug), ...update };
            store.set(where.slug, updated);
            return updated;
          }
          const created = { id: "bp-sheets-1", ...create };
          store.set(where.slug, created);
          return created;
        }
      }
    };

    const r1 = await seedGoogleSheetsBlueprint(fakePrisma);
    const r2 = await seedGoogleSheetsBlueprint(fakePrisma);
    assert.equal(store.size, 1);
    assert.equal(r1.id, r2.id);
    assert.equal(r2.slug, "google-sheets-get-rows");
    assert.equal(r2.responseTransform, "sheets_matrix_to_objects");

    // 2. Matrix-to-objects produces { name, email, company, role, shareLink } and respects maxRows
    const rows = [
      ["name", "email", "company", "role", "shareLink"],
      ...Array.from({ length: 12 }, (_, i) => [
        `Person ${i + 1}`,
        `p${i + 1}@example.com`,
        `Acme ${i + 1}`,
        "Founder",
        `https://example.com/share/${i + 1}`
      ])
    ];

    let capturedUrl = "";
    const fakeApiKey = "AIzaSy_fake_sheets_key";
    const execRes = await connectorNode.execute(
      {
        slug: "google-sheets-get-rows",
        credentialId: "11111111-1111-4111-8111-111111111111",
        config: { spreadsheetId: "sheet_abc", maxRows: 10 },
        timeoutMs: 5000
      },
      {},
      {
        organizationId: "22222222-2222-4222-8222-222222222222",
        blueprintLoader: async () => GOOGLE_SHEETS_GET_ROWS_BLUEPRINT,
        credentialLoader: async () => ({ data: { apiKey: fakeApiKey } }),
        urlValidator: async (u) => new URL(u),
        fetchImpl: async (url) => {
          capturedUrl = url;
          return {
            ok: true,
            status: 200,
            headers: { get: () => "application/json" },
            text: async () => JSON.stringify({ values: rows })
          };
        }
      }
    );

    assert.match(capturedUrl, /key=AIzaSy_fake_sheets_key/);
    assert.equal(execRes.body.length, 10);
    assert.deepEqual(execRes.body[0], {
      name: "Person 1",
      email: "p1@example.com",
      company: "Acme 1",
      role: "Founder",
      shareLink: "https://example.com/share/1"
    });
    assert.equal(JSON.stringify(execRes).includes(fakeApiKey), false);

    // 3. Concise Groq system prompt surfaces google-sheets-get-rows within budget
    const summary = formatConnectorCatalogSummary([GOOGLE_SHEETS_GET_ROWS_BLUEPRINT]);
    assert.match(summary, /google-sheets-get-rows/);
    assert.match(summary, /req:\[spreadsheetId,range\]/);
    const prompt = buildGeneratorSystemPrompt([GOOGLE_SHEETS_GET_ROWS_BLUEPRINT]);
    assert.ok(prompt.length < 2600, `Prompt too large: ${prompt.length} chars`);
  });

  it("computes left-to-right auto layout, schema-aware loop chips, and grouped loop timeline entries", async () => {
    const {
      computeLeftToRightLayout,
      buildVariableChips,
      groupTimelineEntries
    } = await import("../../../apps/web/src/lib/workflow-ui.js");

    const nodes = [
      { id: "t1", position: { x: 0, y: 0 }, data: { nodeType: "trigger.schedule", name: "Daily", config: {} } },
      { id: "c1", position: { x: 0, y: 0 }, data: { nodeType: "action.connector", name: "Sheets", config: { slug: "google-sheets-get-rows" } } },
      { id: "l1", position: { x: 0, y: 0 }, data: { nodeType: "logic.loop", name: "Loop", config: { itemsPath: "steps.c1.body", itemAlias: "item" } } },
      { id: "m1", position: { x: 0, y: 0 }, data: { nodeType: "action.send_email", name: "Email", config: {} } }
    ];
    const edges = [
      { id: "e1", source: "t1", target: "c1" },
      { id: "e2", source: "c1", target: "l1" },
      { id: "e3", source: "l1", target: "m1" }
    ];

    // 1. Left-to-right positions strictly increase along X
    const laidOut = computeLeftToRightLayout(nodes, edges, "t1");
    assert.ok(laidOut[0].position.x < laidOut[1].position.x);
    assert.ok(laidOut[1].position.x < laidOut[2].position.x);
    assert.ok(laidOut[2].position.x < laidOut[3].position.x);

    // 2. Inside logic.loop: shows upstream connector source chip, NOT generic Customer/Message
    const loopChips = buildVariableChips(nodes, "l1", edges, []);
    assert.deepEqual(loopChips.map((c) => c.token), ["{{steps.c1.body}}"]);

    // 3. Downstream action.send_email: shows schema-aware Google Sheets item chips + loop.index
    const emailChips = buildVariableChips(nodes, "m1", edges, []);
    assert.deepEqual(
      emailChips.map((c) => c.token),
      [
        "{{item.name}}",
        "{{item.email}}",
        "{{item.company}}",
        "{{item.role}}",
        "{{item.shareLink}}",
        "{{loop.index}}"
      ]
    );

    // 4. Collapses 10 repeated loop child runs into one expandable group
    const entries = [
      { key: "k0", nodeId: "t1", nodeType: "trigger.schedule", status: "COMPLETED", durationMs: 5 },
      ...Array.from({ length: 10 }, (_, idx) => ({
        key: `mail-${idx}`,
        nodeId: "m1",
        nodeType: "action.send_email",
        status: "COMPLETED",
        durationMs: 12
      })),
      { key: "kl", nodeId: "l1", nodeType: "logic.loop", status: "COMPLETED", durationMs: 125 }
    ];
    const grouped = groupTimelineEntries(entries);
    assert.equal(grouped.length, 3);
    assert.equal(grouped[0].kind, "single");
    assert.equal(grouped[1].kind, "group");
    assert.equal(grouped[1].count, 10);
    assert.equal(grouped[1].completedCount, 10);
    assert.equal(grouped[1].totalDurationMs, 120);
    assert.equal(grouped[2].kind, "single");
  });
});

describe("API client 429 resilience, dedupe & auth-logout guard", () => {
  it("parses Retry-After and computes exponential backoff with jitter", async () => {
    const { parseRetryAfterMs, computeBackoffDelayMs } = await import(
      "../../../apps/web/src/lib/api.js"
    );

    assert.equal(parseRetryAfterMs("3"), 3000);
    assert.equal(parseRetryAfterMs("120"), 30000);
    assert.equal(parseRetryAfterMs("bad-value"), null);
    assert.equal(computeBackoffDelayMs(0, null, () => 0), 1000);
    assert.equal(computeBackoffDelayMs(2, null, () => 0.5), 4200);
    assert.equal(computeBackoffDelayMs(3, 2500, () => 0), 2500);
  });

  it("never logs out on 429/503, coalesces refresh + GETs, and debounces rate-limit toasts", async () => {
    const api = await import("../../../apps/web/src/lib/api.js");
    const origFetch = globalThis.fetch;
    let authFailures = 0;
    let toastCount = 0;
    api.resetRateLimitToastDebounce();
    api.setAuthFailureHandler(() => authFailures++);
    api.setRateLimitHandler(() => toastCount++);
    api.setAccessToken("tok-initial");

    try {
      // 1. 429 on /auth/refresh throws ApiError(429) and NEVER triggers logout
      let refreshCalls = 0;
      globalThis.fetch = async (url) => {
        if (url.endsWith("/auth/refresh")) {
          refreshCalls++;
          await new Promise((r) => setTimeout(r, 20));
          return {
            ok: false,
            status: 429,
            headers: { get: (k) => (k.toLowerCase() === "retry-after" ? "2" : null) },
            json: async () => ({ message: "Too many requests" })
          };
        }
        return {
          ok: false,
          status: 401,
          headers: { get: () => null },
          json: async () => ({ message: "Expired" })
        };
      };

      const [r1, r2] = await Promise.allSettled([
        api.refreshAccessToken(),
        api.refreshAccessToken()
      ]);
      assert.equal(refreshCalls, 1, "Concurrent refresh calls must coalesce into 1");
      assert.equal(r1.status, "rejected");
      assert.equal(r1.reason.status, 429);
      assert.equal(r2.status, "rejected");
      assert.equal(authFailures, 0, "429 on refresh must NEVER log out");
      assert.equal(toastCount, 1, "Debounced toast must fire once per burst");

      // 2. 503 on /auth/refresh throws ApiError(503) and NEVER triggers logout
      globalThis.fetch = async () => ({
        ok: false,
        status: 503,
        headers: { get: () => null },
        json: async () => ({ message: "Unavailable" })
      });
      await assert.rejects(() => api.refreshAccessToken(), (err) => err.status === 503);
      assert.equal(authFailures, 0, "503 on refresh must NEVER log out");

      // 3. Concurrent identical GETs coalesce into 1 HTTP request
      let getCalls = 0;
      globalThis.fetch = async () => {
        getCalls++;
        await new Promise((r) => setTimeout(r, 20));
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ success: true, data: [1, 2, 3] })
        };
      };
      const [g1, g2] = await Promise.all([
        api.apiRequest("/executions?page=1&limit=20"),
        api.apiRequest("/executions?page=1&limit=20")
      ]);
      assert.equal(getCalls, 1, "Concurrent GET requests must coalesce into 1");
      assert.deepEqual(g1.data, [1, 2, 3]);
      assert.deepEqual(g2.data, [1, 2, 3]);

      // 4. Genuine 401 on /auth/refresh DOES trigger logout
      globalThis.fetch = async (url) => {
        if (url.endsWith("/auth/refresh")) {
          return { ok: false, status: 401, headers: { get: () => null }, json: async () => ({}) };
        }
        return { ok: false, status: 401, headers: { get: () => null }, json: async () => ({}) };
      };
      await assert.rejects(
        () => api.apiRequest("/auth/me", { dedupe: false }),
        (err) => err.status === 401
      );
      assert.equal(authFailures, 1, "Genuine 401 refresh failure must trigger logout");
    } finally {
      globalThis.fetch = origFetch;
      api.setAuthFailureHandler(null);
      api.setRateLimitHandler(null);
      api.setAccessToken(null);
    }
  });
});
