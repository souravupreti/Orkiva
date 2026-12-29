import assert from "node:assert/strict";
import { spawn } from "node:child_process";

export const startService = (script, extraEnv = {}) => {
  const proc = spawn("node", [script], {
    cwd: process.cwd(),
    env: { ...process.env, ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"]
  });
  proc._out = "";
  proc._err = "";
  proc.stdout.on("data", (d) => (proc._out += d.toString()));
  proc.stderr.on("data", (d) => (proc._err += d.toString()));
  return proc;
};

export const waitForUrl = async (url, expectedStatus = 200, timeoutMs = 10000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status === expectedStatus) return res;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${url} -> ${expectedStatus}`);
};

export const stopServices = (procs) => {
  for (const proc of procs) {
    try {
      proc.kill("SIGTERM");
    } catch {}
  }
};

export const requestJson = async (
  baseUrl,
  path,
  { method = "GET", token, orgId, body, headers = {} } = {}
) => {
  const reqHeaders = { ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  if (orgId) reqHeaders["x-organization-id"] = orgId;
  if (body !== undefined) reqHeaders["Content-Type"] = "application/json";

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const json = await res.json();
  return { status: res.status, headers: res.headers, body: json };
};

export const getDbCounts = async (prisma) => ({
  users: await prisma.user.count(),
  orgs: await prisma.organization.count(),
  members: await prisma.organizationMember.count(),
  workflows: await prisma.workflow.count(),
  workflowVersions: await prisma.workflowVersion.count(),
  executions: await prisma.workflowExecution.count(),
  executionSteps: await prisma.workflowExecutionStep.count(),
  workflowSchedules: await prisma.workflowSchedule.count(),
  refreshTokens: await prisma.refreshToken.count(),
  credentials: await prisma.credential.count(),
  connectorBlueprints: await prisma.connectorBlueprint.count()
});

export const assertDbCountsMatch = async (prisma, expected) => {
  const actual = await getDbCounts(prisma);
  assert.deepEqual(actual, expected);
};
