import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import jwt from "jsonwebtoken";

process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = "true";

await import("../src/config/env.js");
const { env } = await import("../src/config/env.js");
const { prisma } = await import("@orkiva/database");
const { createExecution } = await import("../src/execution/execution-service.js");
const { getDecryptedCredential } = await import("../src/credentials/credential-service.js");
const { getRedisClient, closeRedisClient } = await import("../src/config/redis.js");
const { buildIdempotencyRedisKey } = await import("../src/webhook/idempotency.js");
const {
  getSchedulerId,
  handleScheduledTick,
  removeWorkflowSchedule
} = await import("../src/schedule/schedule-service.js");
const { workflowQueue } = await import("../src/queue/workflow-queue.js");
const { workflowWorker } = await import("../src/queue/workflow-worker.js");
const {
  startService,
  waitForUrl,
  stopServices,
  requestJson,
  getDbCounts,
  assertDbCountsMatch
} = await import("../../../tests/helpers/test-stack.js");

const WF_PORT = "3102";
const BASE_URL = `http://127.0.0.1:${WF_PORT}`;
const suffix = `${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;

const signToken = (userId) =>
  jwt.sign({ sub: userId }, env.jwtSecret, {
    issuer: "orkiva-auth",
    expiresIn: "15m"
  });

const api = (path, opts) => requestJson(BASE_URL, path, opts);

const procs = [];
const createdUserIds = [];
const createdOrgIds = [];
const createdExecIds = [];
let initialCounts;
let targetServer;
let targetPort;
let lastHttpBody = null;
let lastHttpAuth = null;

before(async () => {
  initialCounts = await getDbCounts(prisma);

  targetServer = http.createServer(async (req, res) => {
    lastHttpAuth = req.headers.authorization || null;
    let raw = "";
    for await (const chunk of req) raw += chunk;
    lastHttpBody = raw ? JSON.parse(raw) : null;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ synced: true, name: lastHttpBody?.name }));
  });
  await new Promise((r) => targetServer.listen(0, "127.0.0.1", r));
  targetPort = targetServer.address().port;

  procs.push(
    startService("services/workflow-service/src/index.js", {
      WORKFLOW_PORT: WF_PORT,
      ALLOW_PRIVATE_WEBHOOK_TARGETS: "true"
    })
  );
  await workflowWorker.waitUntilReady();
  await waitForUrl(`${BASE_URL}/health`);
});

after(async () => {
  stopServices(procs);
  targetServer.close();

  for (const id of createdExecIds) {
    try {
      const job = await workflowQueue.getJob(id);
      if (job) await job.remove();
    } catch {}
  }

  if (createdOrgIds.length > 0) {
    await prisma.workflowExecution.deleteMany({
      where: { organizationId: { in: createdOrgIds } }
    });
    await prisma.workflow.deleteMany({
      where: { organizationId: { in: createdOrgIds } }
    });
    await prisma.credential.deleteMany({
      where: { organizationId: { in: createdOrgIds } }
    });
    await prisma.organization.deleteMany({
      where: { id: { in: createdOrgIds } }
    });
  }
  if (createdUserIds.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  }

  await assertDbCountsMatch(prisma, initialCounts);
  await closeRedisClient();
  await workflowWorker.close();
  await workflowQueue.close();
  await prisma.$disconnect();
});

const waitForExecutionStatus = async (execId, token, orgId, expected) => {
  for (let i = 0; i < 60; i++) {
    const r = await api(`/executions/${execId}`, { token, orgId });
    if (r.status === 200 && r.body.data.status === expected) {
      return r.body.data;
    }
    await new Promise((res) => setTimeout(res, 200));
  }
  throw new Error(`Timed out waiting for execution ${execId} -> ${expected}`);
};

describe("workflow-service API + BullMQ integration", () => {
  it("supports CRUD, cross-org isolation, webhook execution, and email mock", async () => {
    const ownerA = await prisma.user.create({
      data: { name: "WF Owner A", email: `wf-oa-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    const viewerA = await prisma.user.create({
      data: { name: "WF Viewer A", email: `wf-va-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    const ownerB = await prisma.user.create({
      data: { name: "WF Owner B", email: `wf-ob-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    createdUserIds.push(ownerA.id, viewerA.id, ownerB.id);

    const orgA = await prisma.organization.create({
      data: {
        name: "WF Org A",
        slug: `wf-org-a-${suffix}`,
        members: {
          create: [
            { userId: ownerA.id, role: "OWNER" },
            { userId: viewerA.id, role: "VIEWER" }
          ]
        }
      }
    });
    const orgB = await prisma.organization.create({
      data: {
        name: "WF Org B",
        slug: `wf-org-b-${suffix}`,
        members: { create: [{ userId: ownerB.id, role: "OWNER" }] }
      }
    });
    createdOrgIds.push(orgA.id, orgB.id);

    const tOwnerA = signToken(ownerA.id);
    const tViewerA = signToken(viewerA.id);
    const tOwnerB = signToken(ownerB.id);

    // Node catalog
    const nodes = await api("/nodes");
    assert.equal(nodes.status, 200);
    assert.equal(nodes.body.count, 11);

    const secret = "whsec_int_test";
    const def = {
      schemaVersion: 1,
      name: "Webhook Pipeline",
      triggerNodeId: "wh-1",
      nodes: [
        { id: "wh-1", type: "trigger.webhook", name: "Webhook", config: { secret } },
        {
          id: "http-1",
          type: "action.http_request",
          name: "HTTP Call",
          config: {
            url: `http://127.0.0.1:${targetPort}/ingest`,
            method: "POST",
            body: { name: "{{trigger.body.name}}" },
            timeoutMs: 3000
          }
        },
        {
          id: "mail-1",
          type: "action.send_email",
          name: "Welcome Email",
          config: {
            to: "{{trigger.body.email}}",
            subject: "Hi {{trigger.body.name}}",
            body: "Synced: {{steps.http-1.body.name}}"
          }
        }
      ],
      edges: [
        { id: "e1", source: "wh-1", target: "http-1" },
        { id: "e2", source: "http-1", target: "mail-1" }
      ]
    };

    // Viewer cannot create
    assert.equal(
      (await api("/workflows", {
        method: "POST",
        token: tViewerA,
        orgId: orgA.id,
        body: { name: "No", definition: def }
      })).status,
      403
    );

    // Owner creates workflow
    const created = await api("/workflows", {
      method: "POST",
      token: tOwnerA,
      orgId: orgA.id,
      body: { name: "Webhook Pipeline", definition: def }
    });
    assert.equal(created.status, 201);
    const wfId = created.body.data.id;

    // Inline webhook secret MUST be redacted on POST and GET responses
    assert.equal(created.body.data.definition.nodes[0].config.secret, "[REDACTED]");
    assert.equal(JSON.stringify(created.body).includes(secret), false);

    const fetched = await api(`/workflows/${wfId}`, {
      token: tOwnerA,
      orgId: orgA.id
    });
    assert.equal(fetched.status, 200);
    assert.equal(fetched.body.data.definition.nodes[0].config.secret, "[REDACTED]");
    assert.equal(JSON.stringify(fetched.body).includes(secret), false);

    // PUT sending back "[REDACTED]" + node positions must preserve real secret
    const updatedWithRedacted = await api(`/workflows/${wfId}`, {
      method: "PUT",
      token: tOwnerA,
      orgId: orgA.id,
      body: {
        name: "Webhook Pipeline Renamed",
        definition: {
          ...fetched.body.data.definition,
          nodes: fetched.body.data.definition.nodes.map((n, i) => ({
            ...n,
            position: { x: 100 + i * 220, y: 150 }
          }))
        }
      }
    });
    assert.equal(updatedWithRedacted.status, 200);
    assert.equal(updatedWithRedacted.body.data.definition.nodes[0].config.secret, "[REDACTED]");
    assert.deepEqual(updatedWithRedacted.body.data.definition.nodes[0].position, { x: 100, y: 150 });

    // Cross-org 404 & createExecution org mismatch guard
    assert.equal(
      (await api(`/workflows/${wfId}`, { token: tOwnerB, orgId: orgB.id })).status,
      404
    );
    await assert.rejects(
      () => createExecution({ workflowId: wfId, organizationId: orgB.id, triggeredById: ownerB.id }),
      /does not belong to the specified organization/
    );

    // Webhook secret check + trigger
    assert.equal(
      (await api(`/webhooks/${wfId}`, { method: "POST", body: {} })).status,
      401
    );
    const hook = await api(`/webhooks/${wfId}`, {
      method: "POST",
      headers: { "x-webhook-secret": secret, Authorization: "Bearer strip-me" },
      body: { name: "Meera", email: "meera@example.com" }
    });
    assert.equal(hook.status, 202);
    const execId = hook.body.data.executionId;
    createdExecIds.push(execId);

    const completed = await waitForExecutionStatus(execId, tViewerA, orgA.id, "COMPLETED");
    assert.equal("x-webhook-secret" in completed.input.headers, false);
    assert.equal("authorization" in completed.input.headers, false);
    assert.equal(lastHttpBody.name, "Meera");
    assert.equal(completed.output.executionLogs[2].output.provider, "mock");
    assert.equal(completed.output.executionLogs[2].output.body, "Synced: Meera");

    // Delete blocked when executions exist
    assert.equal(
      (await api(`/workflows/${wfId}`, {
        method: "DELETE",
        token: tOwnerA,
        orgId: orgA.id
      })).status,
      409
    );

    // Redis returnvalue excludes raw execution context
    const job = await workflowQueue.getJob(execId);
    assert.deepEqual(job.returnvalue, {
      executionId: execId,
      status: "COMPLETED",
      stepsExecuted: 3
    });

    // Step-level execution logs persisted & queryable
    const stepsRes = await api(`/executions/${execId}/steps`, {
      token: tViewerA,
      orgId: orgA.id
    });
    assert.equal(stepsRes.status, 200);
    assert.equal(
      stepsRes.body.count,
      3,
      `Actual steps: ${JSON.stringify(stepsRes.body.data.map((s) => ({ nodeId: s.nodeId, status: s.status, attempt: s.attempt, error: s.error })))}`
    );
    assert.deepEqual(
      stepsRes.body.data.map((s) => s.nodeId),
      ["wh-1", "http-1", "mail-1"]
    );
    assert.ok(stepsRes.body.data.every((s) => s.status === "COMPLETED" && s.attempt === 1 && s.durationMs >= 0));
    assert.equal(JSON.stringify(stepsRes.body).includes(secret), false);

    // Cross-org steps access blocked (404)
    assert.equal(
      (await api(`/executions/${execId}/steps`, {
        token: tOwnerB,
        orgId: orgB.id
      })).status,
      404
    );

    // Cancel already COMPLETED execution -> 409; VIEWER -> 403
    assert.equal(
      (await api(`/executions/${execId}/cancel`, {
        method: "POST",
        token: tViewerA,
        orgId: orgA.id
      })).status,
      403
    );
    assert.equal(
      (await api(`/executions/${execId}/cancel`, {
        method: "POST",
        token: tOwnerA,
        orgId: orgA.id
      })).status,
      409
    );

    // Cancel PENDING execution while worker is paused
    await workflowWorker.pause();
    const pendingHook = await api(`/webhooks/${wfId}`, {
      method: "POST",
      headers: { "x-webhook-secret": secret },
      body: { name: "Cancelled", email: "cancel@example.com" }
    });
    assert.equal(pendingHook.status, 202);
    const pendingExecId = pendingHook.body.data.executionId;
    createdExecIds.push(pendingExecId);

    // Cross-org cancel blocked (404)
    assert.equal(
      (await api(`/executions/${pendingExecId}/cancel`, {
        method: "POST",
        token: tOwnerB,
        orgId: orgB.id
      })).status,
      404
    );

    const cancelRes = await api(`/executions/${pendingExecId}/cancel`, {
      method: "POST",
      token: tOwnerA,
      orgId: orgA.id
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.body.data.status, "CANCELLED");

    workflowWorker.resume();
    const afterCancel = await api(`/executions/${pendingExecId}`, {
      token: tViewerA,
      orgId: orgA.id
    });
    assert.equal(afterCancel.body.data.status, "CANCELLED");
  });

  it("encrypts credentials, enforces RBAC/cross-org isolation, and injects vault credentials at runtime", async () => {
    const owner = await prisma.user.create({
      data: { name: "Vault Owner", email: `vo-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    const member = await prisma.user.create({
      data: { name: "Vault Member", email: `vm-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    const viewer = await prisma.user.create({
      data: { name: "Vault Viewer", email: `vv-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    const otherOwner = await prisma.user.create({
      data: { name: "Vault Other", email: `vx-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    createdUserIds.push(owner.id, member.id, viewer.id, otherOwner.id);

    const orgA = await prisma.organization.create({
      data: {
        name: "Vault Org A",
        slug: `vault-a-${suffix}`,
        members: {
          create: [
            { userId: owner.id, role: "OWNER" },
            { userId: member.id, role: "MEMBER" },
            { userId: viewer.id, role: "VIEWER" }
          ]
        }
      }
    });
    const orgB = await prisma.organization.create({
      data: {
        name: "Vault Org B",
        slug: `vault-b-${suffix}`,
        members: { create: [{ userId: otherOwner.id, role: "OWNER" }] }
      }
    });
    createdOrgIds.push(orgA.id, orgB.id);

    const tOwner = signToken(owner.id);
    const tMember = signToken(member.id);
    const tViewer = signToken(viewer.id);
    const tOther = signToken(otherOwner.id);

    // RBAC: MEMBER and VIEWER cannot create credentials
    assert.equal(
      (await api("/credentials", {
        method: "POST",
        token: tMember,
        orgId: orgA.id,
        body: { name: "Denied", provider: "http_bearer", data: { token: "nope" } }
      })).status,
      403
    );
    assert.equal(
      (await api("/credentials", {
        method: "POST",
        token: tViewer,
        orgId: orgA.id,
        body: { name: "Denied", provider: "http_bearer", data: { token: "nope" } }
      })).status,
      403
    );

    const rawBearer = "sk_vault_bearer_super_secret";
    const rawWhSecret = "whsec_vault_secret_789";

    const bearerCredRes = await api("/credentials", {
      method: "POST",
      token: tOwner,
      orgId: orgA.id,
      body: {
        name: "CRM Bearer",
        provider: "http_bearer",
        data: { token: rawBearer }
      }
    });
    assert.equal(bearerCredRes.status, 201);
    const bearerCredId = bearerCredRes.body.data.id;
    assert.equal("encryptedData" in bearerCredRes.body.data, false);
    assert.equal("iv" in bearerCredRes.body.data, false);
    assert.equal("authTag" in bearerCredRes.body.data, false);
    assert.equal(JSON.stringify(bearerCredRes.body).includes(rawBearer), false);

    // Duplicate name -> 409
    assert.equal(
      (await api("/credentials", {
        method: "POST",
        token: tOwner,
        orgId: orgA.id,
        body: { name: "CRM Bearer", provider: "http_bearer", data: { token: "dup" } }
      })).status,
      409
    );

    // Verify DB stores ciphertext only (never plaintext)
    const dbRow = await prisma.credential.findUnique({ where: { id: bearerCredId } });
    assert.equal(dbRow.encryptedData.includes(rawBearer), false);
    assert.ok(dbRow.iv && dbRow.authTag && dbRow.keyVersion === 1);

    // Cross-org isolation on API + getDecryptedCredential
    assert.equal(
      (await api(`/credentials/${bearerCredId}`, { token: tOther, orgId: orgB.id })).status,
      404
    );
    await assert.rejects(
      () => getDecryptedCredential(bearerCredId, orgB.id),
      /not found in organization/
    );

    // VIEWER can read metadata only
    const viewerGet = await api(`/credentials/${bearerCredId}`, {
      token: tViewer,
      orgId: orgA.id
    });
    assert.equal(viewerGet.status, 200);
    assert.equal(JSON.stringify(viewerGet.body).includes(rawBearer), false);

    // Create webhook credential and rotate bearer credential
    const whCredRes = await api("/credentials", {
      method: "POST",
      token: tOwner,
      orgId: orgA.id,
      body: { name: "WH Secret", provider: "webhook", data: { secret: rawWhSecret } }
    });
    assert.equal(whCredRes.status, 201);
    const whCredId = whCredRes.body.data.id;

    const rotatedToken = "sk_vault_bearer_rotated_456";
    const patchRes = await api(`/credentials/${bearerCredId}`, {
      method: "PATCH",
      token: tOwner,
      orgId: orgA.id,
      body: { data: { token: rotatedToken } }
    });
    assert.equal(patchRes.status, 200);
    const dbRowAfter = await prisma.credential.findUnique({ where: { id: bearerCredId } });
    assert.notEqual(dbRowAfter.iv, dbRow.iv);

    // Run workflow using BOTH vault credentialIds (webhook secret + bearer token)
    const wfRes = await api("/workflows", {
      method: "POST",
      token: tOwner,
      orgId: orgA.id,
      body: {
        name: "Vault Powered Flow",
        definition: {
          schemaVersion: 1,
          name: "Vault Powered Flow",
          triggerNodeId: "wh-1",
          nodes: [
            { id: "wh-1", type: "trigger.webhook", name: "WH", config: { credentialId: whCredId } },
            {
              id: "http-1",
              type: "action.http_request",
              name: "CRM",
              config: {
                url: `http://127.0.0.1:${targetPort}/crm`,
                method: "POST",
                credentialId: bearerCredId,
                body: { name: "{{trigger.body.name}}" },
                timeoutMs: 3000
              }
            }
          ],
          edges: [{ id: "e1", source: "wh-1", target: "http-1" }]
        }
      }
    });
    assert.equal(wfRes.status, 201);
    const wfId = wfRes.body.data.id;

    // Wrong secret rejected
    assert.equal(
      (await api(`/webhooks/${wfId}`, {
        method: "POST",
        headers: { "x-webhook-secret": "wrong" },
        body: {}
      })).status,
      401
    );

    const hook = await api(`/webhooks/${wfId}`, {
      method: "POST",
      headers: { "x-webhook-secret": rawWhSecret },
      body: { name: "VaultUser" }
    });
    assert.equal(hook.status, 202);
    const execId = hook.body.data.executionId;
    createdExecIds.push(execId);

    const completed = await waitForExecutionStatus(execId, tViewer, orgA.id, "COMPLETED");
    assert.equal(lastHttpAuth, `Bearer ${rotatedToken}`);
    assert.equal(JSON.stringify(completed).includes(rotatedToken), false);
    assert.equal(JSON.stringify(completed).includes(rawWhSecret), false);

    // Delete credential RBAC + OWNER delete
    assert.equal(
      (await api(`/credentials/${bearerCredId}`, {
        method: "DELETE",
        token: tMember,
        orgId: orgA.id
      })).status,
      403
    );
    assert.equal(
      (await api(`/credentials/${bearerCredId}`, {
        method: "DELETE",
        token: tOwner,
        orgId: orgA.id
      })).status,
      200
    );
  });

  it("validates, syncs, executes, prevents overlap, disables, and cleans up scheduled workflows", async () => {
    const owner = await prisma.user.create({
      data: { name: "Sched Owner", email: `so-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    const other = await prisma.user.create({
      data: { name: "Sched Other", email: `sx-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    createdUserIds.push(owner.id, other.id);

    const org = await prisma.organization.create({
      data: {
        name: "Sched Org",
        slug: `sched-org-${suffix}`,
        members: { create: [{ userId: owner.id, role: "OWNER" }] }
      }
    });
    const orgB = await prisma.organization.create({
      data: {
        name: "Sched Org B",
        slug: `sched-org-b-${suffix}`,
        members: { create: [{ userId: other.id, role: "OWNER" }] }
      }
    });
    createdOrgIds.push(org.id, orgB.id);

    const tOwner = signToken(owner.id);
    const tOther = signToken(other.id);

    const makeSchedDef = (cron, timezone = "UTC") => ({
      schemaVersion: 1,
      name: "Scheduled Report",
      triggerNodeId: "s-1",
      nodes: [
        {
          id: "s-1",
          type: "trigger.schedule",
          name: "Cron",
          config: { cron, timezone, input: { report: "daily" } }
        },
        {
          id: "log-1",
          type: "action.log",
          name: "Log",
          config: { message: "{{trigger.report}}" }
        }
      ],
      edges: [{ id: "e1", source: "s-1", target: "log-1" }]
    });

    // Reject invalid cron & invalid timezone
    assert.equal(
      (await api("/workflows", {
        method: "POST",
        token: tOwner,
        orgId: org.id,
        body: { name: "Bad Cron", definition: makeSchedDef("99 99 * * *") }
      })).status,
      400
    );
    assert.equal(
      (await api("/workflows", {
        method: "POST",
        token: tOwner,
        orgId: org.id,
        body: { name: "Bad TZ", definition: makeSchedDef("0 9 * * *", "Mars/Phobos") }
      })).status,
      400
    );

    // Create scheduled workflow -> DB row + BullMQ job scheduler created
    const created = await api("/workflows", {
      method: "POST",
      token: tOwner,
      orgId: org.id,
      body: { name: "Scheduled Report", definition: makeSchedDef("*/30 * * * *", "UTC") }
    });
    assert.equal(created.status, 201);
    const wfId = created.body.data.id;

    try {
      const schedRes = await api(`/workflows/${wfId}/schedule`, {
        token: tOwner,
        orgId: org.id
      });
      assert.equal(schedRes.status, 200);
      assert.equal(schedRes.body.data.isEnabled, true);
      assert.equal(schedRes.body.data.cron, "*/30 * * * *");
      assert.ok(await workflowQueue.getJobScheduler(getSchedulerId(wfId)));

      // Cross-org schedule access blocked (404)
      assert.equal(
        (await api(`/workflows/${wfId}/schedule`, {
          token: tOther,
          orgId: orgB.id
        })).status,
        404
      );

      // Update cron -> sync updates DB + BullMQ scheduler
      const upd = await api(`/workflows/${wfId}`, {
        method: "PUT",
        token: tOwner,
        orgId: org.id,
        body: { definition: makeSchedDef("0 * * * *", "Asia/Kolkata") }
      });
      assert.equal(upd.status, 200);
      const schedAfterUpd = await api(`/workflows/${wfId}/schedule`, {
        token: tOwner,
        orgId: org.id
      });
      assert.equal(schedAfterUpd.body.data.cron, "0 * * * *");
      assert.equal(schedAfterUpd.body.data.timezone, "Asia/Kolkata");

      // Overlap guard: while paused, first tick queues execution, second tick skips
      await workflowWorker.pause();
      const tick1 = await handleScheduledTick({
        workflowId: wfId,
        organizationId: org.id
      });
      assert.equal(tick1.skipped, false);
      createdExecIds.push(tick1.executionId);

      const tick2 = await handleScheduledTick({
        workflowId: wfId,
        organizationId: org.id
      });
      assert.equal(tick2.skipped, true);
      assert.equal(tick2.reason, "previous_execution_in_progress");

      workflowWorker.resume();
      const done = await waitForExecutionStatus(tick1.executionId, tOwner, org.id, "COMPLETED");
      assert.equal(done.input.triggerType, "SCHEDULE");
      assert.equal(done.input.report, "daily");
      const steps = await api(`/executions/${tick1.executionId}/steps`, {
        token: tOwner,
        orgId: org.id
      });
      assert.equal(steps.body.count, 2);

      // Deactivating disables DB schedule & removes BullMQ job scheduler
      const deact = await api(`/workflows/${wfId}`, {
        method: "PUT",
        token: tOwner,
        orgId: org.id,
        body: { isActive: false }
      });
      assert.equal(deact.status, 200);
      const disabledSched = await api(`/workflows/${wfId}/schedule`, {
        token: tOwner,
        orgId: org.id
      });
      assert.equal(disabledSched.body.data.isEnabled, false);
      assert.equal(await workflowQueue.getJobScheduler(getSchedulerId(wfId)), undefined);

      // Create & delete an unexecuted scheduled workflow cleans up scheduler
      const disposable = await api("/workflows", {
        method: "POST",
        token: tOwner,
        orgId: org.id,
        body: { name: "Disposable Cron", definition: makeSchedDef("0 12 * * *") }
      });
      const dispId = disposable.body.data.id;
      assert.ok(await workflowQueue.getJobScheduler(getSchedulerId(dispId)));
      assert.equal(
        (await api(`/workflows/${dispId}`, {
          method: "DELETE",
          token: tOwner,
          orgId: org.id
        })).status,
        200
      );
      assert.equal(await workflowQueue.getJobScheduler(getSchedulerId(dispId)), undefined);
    } finally {
      await removeWorkflowSchedule(wfId);
    }
  });

  it("executes action.llm (mock) via BullMQ and blocks cross-org LLM credential access", async () => {
    const owner = await prisma.user.create({
      data: { name: "LLM Owner", email: `lo-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    const other = await prisma.user.create({
      data: { name: "LLM Other", email: `lx-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    createdUserIds.push(owner.id, other.id);

    const org = await prisma.organization.create({
      data: {
        name: "LLM Org",
        slug: `llm-org-${suffix}`,
        members: { create: [{ userId: owner.id, role: "OWNER" }] }
      }
    });
    const otherOrg = await prisma.organization.create({
      data: {
        name: "LLM Other Org",
        slug: `llm-other-${suffix}`,
        members: { create: [{ userId: other.id, role: "OWNER" }] }
      }
    });
    createdOrgIds.push(org.id, otherOrg.id);

    const tOwner = signToken(owner.id);
    const tOther = signToken(other.id);

    // Store an OpenAI credential in org
    const rawKey = "sk-org-a-super-secret-llm-key";
    const credRes = await api("/credentials", {
      method: "POST",
      token: tOwner,
      orgId: org.id,
      body: { name: "OpenAI Key", provider: "openai", data: { apiKey: rawKey } }
    });
    assert.equal(credRes.status, 201);
    const credId = credRes.body.data.id;

    // Cross-org LLM credential rejected
    await assert.rejects(
      () => getDecryptedCredential(credId, otherOrg.id),
      /not found in organization/
    );

    // Workflow with action.llm (mock) -> action.send_email (mock)
    const wfRes = await api("/workflows", {
      method: "POST",
      token: tOwner,
      orgId: org.id,
      body: {
        name: "AI Lead Summary",
        definition: {
          schemaVersion: 1,
          name: "AI Lead Summary",
          triggerNodeId: "t1",
          nodes: [
            { id: "t1", type: "trigger.manual", name: "Manual", config: {} },
            {
              id: "llm1",
              type: "action.llm",
              name: "Summarize Lead",
              config: {
                provider: "mock",
                systemPrompt: "Summarize for sales",
                prompt: "Lead: {{trigger.leadName}}"
              }
            },
            {
              id: "mail1",
              type: "action.send_email",
              name: "Send Summary",
              config: {
                to: "sales@example.com",
                subject: "New AI Summary",
                body: "{{steps.llm1.text}}"
              }
            }
          ],
          edges: [
            { id: "e1", source: "t1", target: "llm1" },
            { id: "e2", source: "llm1", target: "mail1" }
          ]
        }
      }
    });
    assert.equal(wfRes.status, 201);

    const execRes = await api(`/workflows/${wfRes.body.data.id}/execute`, {
      method: "POST",
      token: tOwner,
      orgId: org.id,
      body: { input: { leadName: "Vikram" } }
    });
    assert.equal(execRes.status, 202);
    const execId = execRes.body.data.executionId;
    createdExecIds.push(execId);

    const completed = await waitForExecutionStatus(execId, tOwner, org.id, "COMPLETED");
    const stepsRes = await api(`/executions/${execId}/steps`, {
      token: tOwner,
      orgId: org.id
    });
    assert.equal(stepsRes.status, 200);
    assert.equal(
      stepsRes.body.count,
      3,
      `Actual steps: ${JSON.stringify(stepsRes.body.data.map((s) => ({ nodeId: s.nodeId, status: s.status, attempt: s.attempt, error: s.error })))}`
    );
    assert.equal(
      stepsRes.body.data[1].output.text,
      "[mock:mock-llm-v1] (Summarize for sales) Lead: Vikram"
    );
    assert.equal(JSON.stringify(completed).includes(rawKey), false);
    assert.equal(JSON.stringify(stepsRes.body).includes(rawKey), false);
    assert.ok(tOther);
  });

  it("POST /workflows/generate returns validated draft without saving and enforces RBAC/org isolation", async () => {
    const owner = await prisma.user.create({
      data: { name: "Gen Owner", email: `go-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    const viewer = await prisma.user.create({
      data: { name: "Gen Viewer", email: `gv-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    const other = await prisma.user.create({
      data: { name: "Gen Other", email: `gx-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    createdUserIds.push(owner.id, viewer.id, other.id);

    const org = await prisma.organization.create({
      data: {
        name: "Gen Org",
        slug: `gen-org-${suffix}`,
        members: {
          create: [
            { userId: owner.id, role: "OWNER" },
            { userId: viewer.id, role: "VIEWER" }
          ]
        }
      }
    });
    const otherOrg = await prisma.organization.create({
      data: {
        name: "Gen Other Org",
        slug: `gen-other-${suffix}`,
        members: { create: [{ userId: other.id, role: "OWNER" }] }
      }
    });
    createdOrgIds.push(org.id, otherOrg.id);

    const tOwner = signToken(owner.id);
    const tViewer = signToken(viewer.id);
    const tOther = signToken(other.id);

    // VIEWER rejected
    assert.equal(
      (await api("/workflows/generate", {
        method: "POST",
        token: tViewer,
        orgId: org.id,
        body: { prompt: "When a webhook arrives, email sales", provider: "mock" }
      })).status,
      403
    );

    // Non-mock without credentialId -> 400
    assert.equal(
      (await api("/workflows/generate", {
        method: "POST",
        token: tOwner,
        orgId: org.id,
        body: { prompt: "When a webhook arrives, email sales", provider: "groq" }
      })).status,
      400
    );

    // Cross-org credentialId -> 404
    const credRes = await api("/credentials", {
      method: "POST",
      token: tOther,
      orgId: otherOrg.id,
      body: { name: "Other Groq Key", provider: "groq", data: { apiKey: "gsk_other_org_secret" } }
    });
    assert.equal(credRes.status, 201);
    const crossOrgRes = await api("/workflows/generate", {
      method: "POST",
      token: tOwner,
      orgId: org.id,
      body: {
        prompt: "When a webhook arrives, summarize with AI and email sales",
        provider: "groq",
        credentialId: credRes.body.data.id
      }
    });
    assert.equal(crossOrgRes.status, 404);
    assert.equal(JSON.stringify(crossOrgRes.body).includes("gsk_other_org_secret"), false);

    // Mock generation returns valid draft and NEVER writes to DB
    const beforeCount = await prisma.workflow.count({ where: { organizationId: org.id } });
    const genRes = await api("/workflows/generate", {
      method: "POST",
      token: tOwner,
      orgId: org.id,
      body: {
        prompt: "When a webhook arrives, summarize with AI and send an email",
        provider: "mock"
      }
    });
    assert.equal(genRes.status, 200);
    assert.equal(genRes.body.data.definition.schemaVersion, 1);
    assert.equal(genRes.body.data.definition.nodes[0].type, "trigger.webhook");
    assert.ok(genRes.body.data.definition.nodes.some((n) => n.type === "action.llm"));
    assert.ok(genRes.body.data.definition.nodes.some((n) => n.type === "action.send_email"));
    const afterCount = await prisma.workflow.count({ where: { organizationId: org.id } });
    assert.equal(afterCount, beforeCount, "Generator must not auto-save workflows to DB");
  });

  it("exposes telemetry and supports POST /executions/:id/replay with RBAC and org scoping", async () => {
    const owner = await prisma.user.create({
      data: { name: "Replay Owner", email: `ro-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    const viewer = await prisma.user.create({
      data: { name: "Replay Viewer", email: `rv-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    const other = await prisma.user.create({
      data: { name: "Replay Other", email: `rx-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    createdUserIds.push(owner.id, viewer.id, other.id);

    const org = await prisma.organization.create({
      data: {
        name: "Replay Org",
        slug: `replay-org-${suffix}`,
        members: {
          create: [
            { userId: owner.id, role: "OWNER" },
            { userId: viewer.id, role: "VIEWER" }
          ]
        }
      }
    });
    const otherOrg = await prisma.organization.create({
      data: {
        name: "Replay Other Org",
        slug: `replay-other-${suffix}`,
        members: { create: [{ userId: other.id, role: "OWNER" }] }
      }
    });
    createdOrgIds.push(org.id, otherOrg.id);

    const tOwner = signToken(owner.id);
    const tViewer = signToken(viewer.id);
    const tOther = signToken(other.id);

    const wfRes = await api("/workflows", {
      method: "POST",
      token: tOwner,
      orgId: org.id,
      body: {
        name: "Replayable LLM Flow",
        definition: {
          schemaVersion: 1,
          name: "Replayable LLM Flow",
          triggerNodeId: "t1",
          nodes: [
            { id: "t1", type: "trigger.manual", name: "Start", config: {} },
            {
              id: "llm1",
              type: "action.llm",
              name: "Summarize",
              config: { provider: "mock", prompt: "Customer: {{trigger.customer}}" }
            }
          ],
          edges: [{ id: "e1", source: "t1", target: "llm1" }]
        }
      }
    });
    assert.equal(wfRes.status, 201);

    const firstExec = await api(`/workflows/${wfRes.body.data.id}/execute`, {
      method: "POST",
      token: tOwner,
      orgId: org.id,
      body: { input: { customer: "Aarav" } }
    });
    assert.equal(firstExec.status, 202);
    const origId = firstExec.body.data.executionId;
    createdExecIds.push(origId);

    const origDone = await waitForExecutionStatus(origId, tOwner, org.id, "COMPLETED");
    assert.equal(origDone.telemetry.llmStepCount, 1);
    assert.ok(origDone.telemetry.totalTokens > 0);
    assert.equal(origDone.telemetry.estimatedCostUsd, 0);
    assert.equal(origDone.output.status, "COMPLETED");
    assert.equal(origDone.output.executionLogs.length, 2);

    // List summary includes telemetry without dumping raw output
    const listRes = await api("/executions?page=1&limit=10", { token: tViewer, orgId: org.id });
    assert.equal(listRes.status, 200);
    const listedRow = listRes.body.data.find((r) => r.id === origId);
    assert.ok(listedRow);
    assert.equal(listedRow.telemetry.llmStepCount, 1);
    assert.equal("output" in listedRow, false);

    // VIEWER cannot replay (403)
    assert.equal(
      (await api(`/executions/${origId}/replay`, {
        method: "POST",
        token: tViewer,
        orgId: org.id
      })).status,
      403
    );

    // Cross-org / unknown execution cannot replay (404)
    assert.equal(
      (await api(`/executions/${origId}/replay`, {
        method: "POST",
        token: tOther,
        orgId: otherOrg.id
      })).status,
      404
    );

    // OWNER replays -> 202 with new executionId using stored input
    const replayRes = await api(`/executions/${origId}/replay`, {
      method: "POST",
      token: tOwner,
      orgId: org.id
    });
    assert.equal(replayRes.status, 202);
    const replayId = replayRes.body.data.executionId;
    assert.notEqual(replayId, origId);
    assert.equal(replayRes.body.data.replayedFromExecutionId, origId);
    createdExecIds.push(replayId);

    const replayDone = await waitForExecutionStatus(replayId, tOwner, org.id, "COMPLETED");
    assert.deepEqual(replayDone.input, { customer: "Aarav" });
    assert.equal(replayDone.telemetry.llmStepCount, 1);
  });

  it("deduplicates repeated webhook deliveries with Idempotency-Key per workflow", async () => {
    const owner = await prisma.user.create({
      data: { name: "Idemp Owner", email: `io-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    createdUserIds.push(owner.id);

    const org = await prisma.organization.create({
      data: {
        name: "Idemp Org",
        slug: `idemp-org-${suffix}`,
        members: { create: [{ userId: owner.id, role: "OWNER" }] }
      }
    });
    createdOrgIds.push(org.id);

    const tOwner = signToken(owner.id);

    const makeHookDef = (name) => ({
      schemaVersion: 1,
      name,
      triggerNodeId: "wh1",
      nodes: [
        { id: "wh1", type: "trigger.webhook", name: "Webhook", config: {} },
        { id: "log1", type: "action.log", name: "Log", config: { message: "ok" } }
      ],
      edges: [{ id: "e1", source: "wh1", target: "log1" }]
    });

    const wf1 = await api("/workflows", {
      method: "POST",
      token: tOwner,
      orgId: org.id,
      body: { name: "Hook WF 1", definition: makeHookDef("Hook WF 1") }
    });
    const wf2 = await api("/workflows", {
      method: "POST",
      token: tOwner,
      orgId: org.id,
      body: { name: "Hook WF 2", definition: makeHookDef("Hook WF 2") }
    });
    assert.equal(wf1.status, 201);
    assert.equal(wf2.status, 201);

    const wf1Id = wf1.body.data.id;
    const wf2Id = wf2.body.data.id;
    const idempKey = `evt-p35-${suffix}`;
    const redis = await getRedisClient();

    try {
      // Invalid / empty / oversized Idempotency-Key -> 400
      assert.equal(
        (await api(`/webhooks/${wf1Id}`, {
          method: "POST",
          headers: { "Idempotency-Key": "   " },
          body: {}
        })).status,
        400
      );
      assert.equal(
        (await api(`/webhooks/${wf1Id}`, {
          method: "POST",
          headers: { "Idempotency-Key": "x".repeat(129) },
          body: {}
        })).status,
        400
      );

      // 1. First delivery with Idempotency-Key -> 202, deduplicated: false
      const first = await api(`/webhooks/${wf1Id}`, {
        method: "POST",
        headers: { "Idempotency-Key": idempKey },
        body: { event: "order.created" }
      });
      assert.equal(first.status, 202);
      assert.equal(first.body.data.deduplicated, false);
      const firstExecId = first.body.data.executionId;
      createdExecIds.push(firstExecId);

      // 2. Duplicate delivery with same key -> 200, deduplicated: true, same executionId
      const dup = await api(`/webhooks/${wf1Id}`, {
        method: "POST",
        headers: { "X-Idempotency-Key": idempKey },
        body: { event: "order.created" }
      });
      assert.equal(dup.status, 200);
      assert.equal(dup.body.data.deduplicated, true);
      assert.equal(dup.body.data.executionId, firstExecId);
      assert.equal(
        await prisma.workflowExecution.count({ where: { workflowId: wf1Id } }),
        1
      );

      // 3. Same key on a DIFFERENT workflow succeeds independently
      const otherWf = await api(`/webhooks/${wf2Id}`, {
        method: "POST",
        headers: { "Idempotency-Key": idempKey },
        body: { event: "order.created" }
      });
      assert.equal(otherWf.status, 202);
      assert.equal(otherWf.body.data.deduplicated, false);
      assert.notEqual(otherWf.body.data.executionId, firstExecId);
      createdExecIds.push(otherWf.body.data.executionId);

      // 4. Missing header preserves non-idempotent behavior (creates two executions)
      const noKey1 = await api(`/webhooks/${wf1Id}`, { method: "POST", body: { n: 1 } });
      const noKey2 = await api(`/webhooks/${wf1Id}`, { method: "POST", body: { n: 2 } });
      assert.equal(noKey1.status, 202);
      assert.equal(noKey2.status, 202);
      assert.notEqual(noKey1.body.data.executionId, noKey2.body.data.executionId);
      createdExecIds.push(noKey1.body.data.executionId, noKey2.body.data.executionId);

      await waitForExecutionStatus(firstExecId, tOwner, org.id, "COMPLETED");
      await waitForExecutionStatus(otherWf.body.data.executionId, tOwner, org.id, "COMPLETED");
      await waitForExecutionStatus(noKey1.body.data.executionId, tOwner, org.id, "COMPLETED");
      await waitForExecutionStatus(noKey2.body.data.executionId, tOwner, org.id, "COMPLETED");
    } finally {
      await redis.del(
        buildIdempotencyRedisKey(wf1Id, idempKey),
        buildIdempotencyRedisKey(wf2Id, idempKey)
      );
    }
  });

  it("snapshots WorkflowVersion on create/definition update and supports rollback (P3-7)", async () => {
    const owner = await prisma.user.create({
      data: { name: "Ver Owner", email: `ver-owner-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    const viewer = await prisma.user.create({
      data: { name: "Ver Viewer", email: `ver-viewer-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    const other = await prisma.user.create({
      data: { name: "Ver Other", email: `ver-other-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    createdUserIds.push(owner.id, viewer.id, other.id);

    const org = await prisma.organization.create({
      data: {
        name: "Ver Org",
        slug: `ver-org-${suffix}`,
        members: {
          create: [
            { userId: owner.id, role: "OWNER" },
            { userId: viewer.id, role: "VIEWER" }
          ]
        }
      }
    });
    const otherOrg = await prisma.organization.create({
      data: {
        name: "Ver Other Org",
        slug: `ver-other-${suffix}`,
        members: { create: [{ userId: other.id, role: "OWNER" }] }
      }
    });
    createdOrgIds.push(org.id, otherOrg.id);

    const tOwner = signToken(owner.id);
    const tViewer = signToken(viewer.id);
    const tOther = signToken(other.id);

    const defV1 = {
      schemaVersion: 1,
      name: "Versioned Flow",
      triggerNodeId: "t1",
      nodes: [
        { id: "t1", type: "trigger.manual", name: "Start", config: {} },
        { id: "a1", type: "action.log", name: "Step 1", config: { message: "v1" } }
      ],
      edges: [{ id: "e1", source: "t1", target: "a1" }]
    };

    const created = await api("/workflows", {
      method: "POST",
      token: tOwner,
      orgId: org.id,
      body: { name: "Versioned Flow", definition: defV1 }
    });
    assert.equal(created.status, 201);
    const wfId = created.body.data.id;

    // Metadata-only update must NOT create a duplicate version snapshot
    assert.equal(
      (await api(`/workflows/${wfId}`, {
        method: "PUT",
        token: tOwner,
        orgId: org.id,
        body: { name: "Versioned Flow Renamed", isActive: false }
      })).status,
      200
    );

    const afterMeta = await api(`/workflows/${wfId}/versions`, {
      token: tViewer,
      orgId: org.id
    });
    assert.equal(afterMeta.status, 200);
    assert.equal(afterMeta.body.count, 1);
    assert.equal(afterMeta.body.data[0].version, 1);
    assert.equal(afterMeta.body.data[0].nodeCount, 2);

    // Definition update creates v2
    const defV2 = {
      ...defV1,
      nodes: [
        ...defV1.nodes,
        { id: "a2", type: "action.log", name: "Step 2", config: { message: "v2" } }
      ],
      edges: [...defV1.edges, { id: "e2", source: "a1", target: "a2" }]
    };
    assert.equal(
      (await api(`/workflows/${wfId}`, {
        method: "PUT",
        token: tOwner,
        orgId: org.id,
        body: { definition: defV2 }
      })).status,
      200
    );

    const listRes = await api(`/workflows/${wfId}/versions`, {
      token: tOwner,
      orgId: org.id
    });
    assert.equal(listRes.status, 200);
    assert.deepEqual(
      listRes.body.data.map((v) => v.version),
      [2, 1]
    );
    assert.equal(listRes.body.data[0].nodeCount, 3);
    assert.equal(listRes.body.data[1].nodeCount, 2);
    const v1Id = listRes.body.data[1].id;

    // Cross-org version listing & rollback -> 404
    assert.equal(
      (await api(`/workflows/${wfId}/versions`, {
        token: tOther,
        orgId: otherOrg.id
      })).status,
      404
    );
    assert.equal(
      (await api(`/workflows/${wfId}/versions/${v1Id}/rollback`, {
        method: "POST",
        token: tOther,
        orgId: otherOrg.id
      })).status,
      404
    );

    // VIEWER cannot rollback -> 403
    assert.equal(
      (await api(`/workflows/${wfId}/versions/${v1Id}/rollback`, {
        method: "POST",
        token: tViewer,
        orgId: org.id
      })).status,
      403
    );

    // OWNER rolls back to v1 -> restores defV1 and appends v3 (immutable history preserved)
    const rollbackRes = await api(`/workflows/${wfId}/versions/${v1Id}/rollback`, {
      method: "POST",
      token: tOwner,
      orgId: org.id
    });
    assert.equal(rollbackRes.status, 200);
    assert.equal(rollbackRes.body.data.restoredFromVersion, 1);
    assert.equal(rollbackRes.body.data.newVersion, 3);
    assert.equal(rollbackRes.body.data.workflow.definition.nodes.length, 2);

    const afterRollback = await api(`/workflows/${wfId}/versions`, {
      token: tOwner,
      orgId: org.id
    });
    assert.deepEqual(
      afterRollback.body.data.map((v) => v.version),
      [3, 2, 1]
    );
    assert.match(afterRollback.body.data[0].description, /Rolled back to v1/);
  });

  it("POST /workflows/:id/ai-edit returns preview without mutating DB and enforces RBAC/org scoping", async () => {
    const owner = await prisma.user.create({
      data: { name: "AI Edit Owner", email: `aie-owner-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    const viewer = await prisma.user.create({
      data: { name: "AI Edit Viewer", email: `aie-viewer-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    const other = await prisma.user.create({
      data: { name: "AI Edit Other", email: `aie-other-${suffix}@orkiva.test`, passwordHash: "x" }
    });
    createdUserIds.push(owner.id, viewer.id, other.id);

    const org = await prisma.organization.create({
      data: {
        name: "AI Edit Org",
        slug: `aie-org-${suffix}`,
        members: {
          create: [
            { userId: owner.id, role: "OWNER" },
            { userId: viewer.id, role: "VIEWER" }
          ]
        }
      }
    });
    const otherOrg = await prisma.organization.create({
      data: {
        name: "AI Edit Other Org",
        slug: `aie-other-${suffix}`,
        members: { create: [{ userId: other.id, role: "OWNER" }] }
      }
    });
    createdOrgIds.push(org.id, otherOrg.id);

    const tOwner = signToken(owner.id);
    const tViewer = signToken(viewer.id);
    const tOther = signToken(other.id);

    const created = await api("/workflows", {
      method: "POST",
      token: tOwner,
      orgId: org.id,
      body: {
        name: "Editable Flow",
        definition: {
          schemaVersion: 1,
          name: "Editable Flow",
          triggerNodeId: "t1",
          nodes: [
            { id: "t1", type: "trigger.manual", name: "Start", config: {} },
            { id: "a1", type: "action.log", name: "Log 1", config: { message: "hi" } }
          ],
          edges: [{ id: "e1", source: "t1", target: "a1" }]
        }
      }
    });
    assert.equal(created.status, 201);
    const wfId = created.body.data.id;

    // VIEWER -> 403
    assert.equal(
      (await api(`/workflows/${wfId}/ai-edit`, {
        method: "POST",
        token: tViewer,
        orgId: org.id,
        body: { instruction: "Add a log step", provider: "mock" }
      })).status,
      403
    );

    // Cross-org -> 404
    assert.equal(
      (await api(`/workflows/${wfId}/ai-edit`, {
        method: "POST",
        token: tOther,
        orgId: otherOrg.id,
        body: { instruction: "Add a log step", provider: "mock" }
      })).status,
      404
    );

    // OWNER gets preview without mutating saved workflow or creating a new version
    const editRes = await api(`/workflows/${wfId}/ai-edit`, {
      method: "POST",
      token: tOwner,
      orgId: org.id,
      body: { instruction: "Add a final audit log step", provider: "mock" }
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.body.data.definition.nodes.length, 3);
    assert.ok(editRes.body.data.summary.length > 0);

    const saved = await api(`/workflows/${wfId}`, { token: tOwner, orgId: org.id });
    assert.equal(saved.body.data.definition.nodes.length, 2, "DB workflow must not be overwritten");
    const versions = await api(`/workflows/${wfId}/versions`, { token: tOwner, orgId: org.id });
    assert.equal(versions.body.count, 1, "No new WorkflowVersion until user saves");
  });
});
