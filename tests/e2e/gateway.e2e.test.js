import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import "../../services/workflow-service/src/config/env.js";
import { prisma } from "@orkiva/database";
import { workflowQueue } from "../../services/workflow-service/src/queue/workflow-queue.js";
import { workflowWorker } from "../../services/workflow-service/src/queue/workflow-worker.js";
import {
  startService,
  waitForUrl,
  stopServices,
  requestJson,
  getDbCounts,
  assertDbCountsMatch
} from "../helpers/test-stack.js";

const GW_URL = "http://127.0.0.1:3000";
const PASSWORD = "StrongPassword123!";
const suffix = `${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;

const api = (path, opts) => requestJson(GW_URL, path, opts);

const procs = [];
let wfProc;
let createdUserId = null;
let createdOrgId = null;
let createdExecId = null;
let initialCounts;

before(async () => {
  initialCounts = await getDbCounts(prisma);
  procs.push(
    startService("services/auth-service/src/index.js", { AUTH_PORT: "3001" })
  );
  wfProc = startService("services/workflow-service/src/index.js", {
    WORKFLOW_PORT: "3002"
  });
  procs.push(wfProc);
  procs.push(
    startService("services/api-gateway/src/index.js", {
      PORT: "3000",
      AUTH_SERVICE_URL: "http://127.0.0.1:3001",
      WORKFLOW_SERVICE_URL: "http://127.0.0.1:3002",
      CORS_ORIGINS: "http://localhost:5173",
      AUTH_RATE_LIMIT_MAX: "5"
    })
  );

  await workflowWorker.waitUntilReady();
  await waitForUrl("http://127.0.0.1:3001/health");
  await waitForUrl("http://127.0.0.1:3002/health");
  await waitForUrl(`${GW_URL}/health`);
});

after(async () => {
  stopServices(procs);

  if (createdExecId) {
    try {
      const job = await workflowQueue.getJob(createdExecId);
      if (job) await job.remove();
    } catch {}
  }

  if (createdOrgId) {
    await prisma.workflowExecution.deleteMany({
      where: { organizationId: createdOrgId }
    });
    await prisma.workflow.deleteMany({ where: { organizationId: createdOrgId } });
    await prisma.organization.deleteMany({ where: { id: createdOrgId } });
  }
  if (createdUserId) {
    await prisma.user.deleteMany({ where: { id: createdUserId } });
  }

  await assertDbCountsMatch(prisma, initialCounts);
  await workflowWorker.close();
  await workflowQueue.close();
  await prisma.$disconnect();
});

describe("API Gateway end-to-end", () => {
  it("serves /health, /ready on all 3 services, propagates x-request-id, and enforces security headers/CORS", async () => {
    const health = await api("/health");
    assert.equal(health.status, 200);
    assert.equal(health.body.status, "ok");
    assert.equal(health.body.service, "api-gateway");
    assert.ok(health.headers.get("x-request-id"), "Gateway must generate x-request-id");
    assert.equal(health.headers.get("x-content-type-options"), "nosniff");

    const customReqId = `req-p24-${suffix}`;
    const authHealth = await requestJson("http://127.0.0.1:3001", "/health", {
      headers: { "x-request-id": customReqId }
    });
    assert.equal(authHealth.status, 200);
    assert.equal(authHealth.body.status, "ok");
    assert.equal(authHealth.body.service, "auth-service");
    assert.equal(authHealth.headers.get("x-request-id"), customReqId);

    const wfHealth = await requestJson("http://127.0.0.1:3002", "/health", {
      headers: { "x-request-id": customReqId }
    });
    assert.equal(wfHealth.status, 200);
    assert.equal(wfHealth.body.status, "ok");
    assert.equal(wfHealth.body.service, "workflow-service");
    assert.equal(wfHealth.headers.get("x-request-id"), customReqId);

    // Verify x-request-id propagates from gateway to upstream service
    const proxied = await api("/api/nodes", {
      headers: { "x-request-id": customReqId }
    });
    assert.equal(proxied.status, 200);
    assert.equal(proxied.headers.get("x-request-id"), customReqId);

    const authReady = await requestJson("http://127.0.0.1:3001", "/ready");
    assert.equal(authReady.status, 200);
    assert.deepEqual(authReady.body.checks, { database: "up" });

    const wfReady = await requestJson("http://127.0.0.1:3002", "/ready");
    assert.equal(wfReady.status, 200);
    assert.deepEqual(wfReady.body.checks, { database: "up", redis: "up" });

    const ready = await api("/ready");
    assert.equal(ready.status, 200);
    assert.deepEqual(ready.body.checks, {
      authService: "up",
      workflowService: "up",
      database: "up"
    });

    const corsOk = await api("/health", {
      headers: { Origin: "http://localhost:5173" }
    });
    assert.equal(
      corsOk.headers.get("access-control-allow-origin"),
      "http://localhost:5173"
    );

    const corsDenied = await api("/health", {
      headers: { Origin: "https://blocked.example.com" }
    });
    assert.equal(corsDenied.status, 403);

    const spoof = await api("/api/auth/me", {
      headers: { "x-user-id": "00000000-0000-0000-0000-000000000000" }
    });
    assert.equal(spoof.status, 401);
  });

  it("completes Auth -> Org -> Workflow -> Webhook -> Completed Execution through :3000", async () => {
    const email = `e2e-${suffix}@orkiva.test`;
    const reg = await api("/api/auth/register", {
      method: "POST",
      body: { name: "E2E User", email, password: PASSWORD }
    });
    assert.equal(reg.status, 201);
    createdUserId = reg.body.user.id;

    const login = await api("/api/auth/login", {
      method: "POST",
      body: { email, password: PASSWORD }
    });
    assert.equal(login.status, 200);
    const token = login.body.accessToken;

    const org = await api("/api/organizations", {
      method: "POST",
      token,
      body: { name: "E2E Org" }
    });
    assert.equal(org.status, 201);
    createdOrgId = org.body.organization.id;

    const nodes = await api("/api/nodes");
    assert.equal(nodes.status, 200);
    assert.equal(nodes.body.count, 11);

    const wf = await api("/api/workflows", {
      method: "POST",
      token,
      orgId: createdOrgId,
      body: {
        name: "E2E Webhook Flow",
        definition: {
          schemaVersion: 1,
          name: "E2E Webhook Flow",
          triggerNodeId: "wh-1",
          nodes: [
            { id: "wh-1", type: "trigger.webhook", name: "WH", config: { secret: "e2e_sec" } },
            {
              id: "mail-1",
              type: "action.send_email",
              name: "Email",
              config: {
                to: "{{trigger.body.email}}",
                subject: "Hello {{trigger.body.name}}",
                body: "E2E verified"
              }
            }
          ],
          edges: [{ id: "e1", source: "wh-1", target: "mail-1" }]
        }
      }
    });
    assert.equal(wf.status, 201);

    const hook = await api(`/api/webhooks/${wf.body.data.id}`, {
      method: "POST",
      headers: { "x-webhook-secret": "e2e_sec" },
      body: { name: "Kiran", email: "kiran@example.com" }
    });
    assert.equal(hook.status, 202);
    createdExecId = hook.body.data.executionId;

    let completed = null;
    for (let i = 0; i < 40; i++) {
      const r = await api(`/api/executions/${createdExecId}`, {
        token,
        orgId: createdOrgId
      });
      if (r.status === 200 && r.body.data.status === "COMPLETED") {
        completed = r.body.data;
        break;
      }
      await new Promise((res) => setTimeout(res, 200));
    }
    assert.ok(completed, "E2E execution did not complete");
    assert.equal(completed.output.executionLogs[1].output.subject, "Hello Kiran");

    const list = await api("/api/executions?status=COMPLETED", {
      token,
      orgId: createdOrgId
    });
    assert.equal(list.status, 200);
    assert.equal(list.body.data.length, 1);
  });

  it("enforces auth rate limiting (429) and reports 503/502 when workflow-service stops", async () => {
    let hit429 = false;
    for (let i = 0; i < 6; i++) {
      const r = await api("/api/auth/login", {
        method: "POST",
        body: { email: "nobody@orkiva.test", password: "wrong" }
      });
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    assert.equal(hit429, true);

    wfProc.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 400));

    const ready = await api("/ready");
    assert.equal(ready.status, 503);
    assert.equal(ready.body.checks.workflowService, "down");
    assert.equal(ready.body.checks.authService, "up");
    assert.equal(ready.body.checks.database, "up");

    const downProxy = await api("/api/nodes");
    assert.equal(downProxy.status, 502);
  });
});
