import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import "../../workflow-service/src/config/env.js";
import { prisma } from "@orkiva/database";
import {
  startService,
  waitForUrl,
  stopServices,
  requestJson,
  getDbCounts,
  assertDbCountsMatch
} from "../../../tests/helpers/test-stack.js";

const AUTH_PORT = "3101";
const BASE_URL = `http://127.0.0.1:${AUTH_PORT}`;
const PASSWORD = "StrongPassword123!";
const suffix = `${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;

const procs = [];
const createdUserIds = [];
const createdOrgIds = [];
let initialCounts;

const api = (path, opts) => requestJson(BASE_URL, path, opts);

const registerAndLogin = async (label) => {
  const email = `int-auth-${label}-${suffix}@orkiva.test`;
  const reg = await api("/auth/register", {
    method: "POST",
    body: { name: `User ${label}`, email, password: PASSWORD }
  });
  assert.equal(reg.status, 201);
  assert.equal("passwordHash" in reg.body.user, false);
  assert.ok(reg.body.accessToken, "register must issue accessToken");
  assert.match(reg.headers.get("set-cookie") || "", /orkiva_refresh_token=.*HttpOnly/i);
  createdUserIds.push(reg.body.user.id);

  const login = await api("/auth/login", {
    method: "POST",
    body: { email, password: PASSWORD }
  });
  assert.equal(login.status, 200);
  return { id: reg.body.user.id, email, token: login.body.accessToken };
};

before(async () => {
  initialCounts = await getDbCounts(prisma);
  procs.push(
    startService("services/auth-service/src/index.js", {
      AUTH_PORT
    })
  );
  await waitForUrl(`${BASE_URL}/health`);
});

after(async () => {
  stopServices(procs);
  if (createdOrgIds.length > 0) {
    await prisma.workflowExecution.deleteMany({
      where: { organizationId: { in: createdOrgIds } }
    });
    await prisma.workflow.deleteMany({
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
  await prisma.$disconnect();
});

describe("auth-service & organization RBAC integration", () => {
  let owner, admin, member, viewer, owner2, orgAId, orgBId, orgBSlug;

  it("registers, logs in, rejects bad password/token, and serves /auth/me", async () => {
    owner = await registerAndLogin("owner");
    admin = await registerAndLogin("admin");
    member = await registerAndLogin("member");
    viewer = await registerAndLogin("viewer");
    owner2 = await registerAndLogin("owner2");

    const dup = await api("/auth/register", {
      method: "POST",
      body: { name: "Dup", email: owner.email, password: PASSWORD }
    });
    assert.equal(dup.status, 409);

    const wrongPw = await api("/auth/login", {
      method: "POST",
      body: { email: owner.email, password: "WrongPassword!" }
    });
    assert.equal(wrongPw.status, 401);

    const me = await api("/auth/me", { token: owner.token });
    assert.equal(me.status, 200);
    assert.equal(me.body.user.id, owner.id);
    assert.equal("passwordHash" in me.body.user, false);

    assert.equal((await api("/auth/me")).status, 401);
    assert.equal((await api("/auth/me", { token: "bad.token.here" })).status, 401);

    // Unknown email returns same generic 401 (runs dummy Argon2 verify)
    const unknownLogin = await api("/auth/login", {
      method: "POST",
      body: { email: "does-not-exist@orkiva.test", password: PASSWORD }
    });
    assert.equal(unknownLogin.status, 401);
    assert.equal(unknownLogin.body.message, "Invalid email or password");
  });

  it("rotates refresh tokens, detects reuse, handles cookie/body, and logs out sessions", async () => {
    // 1. Login issues refresh token in JSON + HttpOnly SameSite=Lax cookie, stored hashed in DB
    const login1 = await api("/auth/login", {
      method: "POST",
      body: { email: owner.email, password: PASSWORD }
    });
    assert.equal(login1.status, 200);
    const r1 = login1.body.refreshToken;
    assert.ok(r1);
    const setCookie1 = login1.headers.get("set-cookie") || "";
    assert.match(setCookie1, /orkiva_refresh_token=/);
    assert.match(setCookie1, /HttpOnly/i);
    assert.match(setCookie1, /SameSite=Lax/i);

    const expectedHash1 = crypto.createHash("sha256").update(r1).digest("hex");
    const dbToken1 = await prisma.refreshToken.findUnique({
      where: { tokenHash: expectedHash1 }
    });
    assert.ok(dbToken1, "Refresh token must be stored as SHA-256 hash");
    assert.equal(dbToken1.tokenHash === r1, false, "Plaintext token must NEVER be stored");

    // 2. Rotate via JSON body (r1 -> r2)
    const rot1 = await api("/auth/refresh", {
      method: "POST",
      body: { refreshToken: r1 }
    });
    assert.equal(rot1.status, 200);
    const r2 = rot1.body.refreshToken;
    assert.ok(r2 && r2 !== r1);
    assert.ok(rot1.body.accessToken);

    const dbToken1After = await prisma.refreshToken.findUnique({
      where: { id: dbToken1.id }
    });
    assert.ok(dbToken1After.revokedAt instanceof Date);
    assert.ok(dbToken1After.replacedByTokenId);

    // 3. Rotate via HttpOnly cookie (r2 -> r3)
    const rot2 = await api("/auth/refresh", {
      method: "POST",
      headers: { Cookie: `orkiva_refresh_token=${encodeURIComponent(r2)}` }
    });
    assert.equal(rot2.status, 200);
    const r3 = rot2.body.refreshToken;
    assert.ok(r3 && r3 !== r2);

    // 4. Reuse detection: presenting old revoked r1 revokes the ENTIRE family (including r3)
    const reuse = await api("/auth/refresh", {
      method: "POST",
      body: { refreshToken: r1 }
    });
    assert.equal(reuse.status, 401);
    assert.match(reuse.body.message, /reuse/i);

    const afterReuse = await api("/auth/refresh", {
      method: "POST",
      body: { refreshToken: r3 }
    });
    assert.equal(afterReuse.status, 401);

    // 5. Expired token rejected
    const expRaw = crypto.randomBytes(32).toString("base64url");
    await prisma.refreshToken.create({
      data: {
        userId: owner.id,
        tokenHash: crypto.createHash("sha256").update(expRaw).digest("hex"),
        familyId: crypto.randomUUID(),
        expiresAt: new Date(Date.now() - 1000)
      }
    });
    const expRes = await api("/auth/refresh", {
      method: "POST",
      body: { refreshToken: expRaw }
    });
    assert.equal(expRes.status, 401);
    assert.match(expRes.body.message, /expired/i);

    // 6. Single-session logout revokes only that session
    const sA = await api("/auth/login", {
      method: "POST",
      body: { email: owner.email, password: PASSWORD }
    });
    const sB = await api("/auth/login", {
      method: "POST",
      body: { email: owner.email, password: PASSWORD }
    });
    const outA = await api("/auth/logout", {
      method: "POST",
      body: { refreshToken: sA.body.refreshToken }
    });
    assert.equal(outA.status, 200);
    assert.equal(
      (await api("/auth/refresh", {
        method: "POST",
        body: { refreshToken: sA.body.refreshToken }
      })).status,
      401
    );

    // 7. logout-all revokes all remaining sessions for owner
    const outAll = await api("/auth/logout-all", {
      method: "POST",
      token: sB.body.accessToken
    });
    assert.equal(outAll.status, 200);
    assert.ok(outAll.body.revokedCount >= 1);
    assert.equal(
      (await api("/auth/refresh", {
        method: "POST",
        body: { refreshToken: sB.body.refreshToken }
      })).status,
      401
    );
  });

  it("manages organizations, slug collisions, and cross-org isolation", async () => {
    const oA = await api("/organizations", {
      method: "POST",
      token: owner.token,
      body: { name: "Int Org A" }
    });
    assert.equal(oA.status, 201);
    orgAId = oA.body.organization.id;
    createdOrgIds.push(orgAId);

    const oB = await api("/organizations", {
      method: "POST",
      token: owner2.token,
      body: { name: "Int Org B" }
    });
    assert.equal(oB.status, 201);
    orgBId = oB.body.organization.id;
    orgBSlug = oB.body.organization.slug;
    createdOrgIds.push(orgBId);

    const list = await api("/organizations", { token: owner.token });
    assert.equal(list.status, 200);
    assert.equal(list.body.organizations[0].role, "OWNER");

    assert.equal(
      (await api(`/organizations/${orgAId}`, { token: owner2.token })).status,
      403
    );
    assert.equal(
      (await api("/organizations/not-a-uuid", { token: owner.token })).status,
      400
    );

    const upd = await api(`/organizations/${orgAId}`, {
      method: "PATCH",
      token: owner.token,
      body: { name: "Int Org A Updated" }
    });
    assert.equal(upd.status, 200);

    const collision = await api(`/organizations/${orgAId}`, {
      method: "PATCH",
      token: owner.token,
      body: { slug: orgBSlug }
    });
    assert.equal(collision.status, 409);
  });

  it("enforces membership RBAC, privilege-escalation guards, and last-OWNER protection", async () => {
    assert.equal(
      (await api(`/organizations/${orgAId}/members`, {
        method: "POST",
        token: owner.token,
        body: { email: admin.email, role: "ADMIN" }
      })).status,
      201
    );
    assert.equal(
      (await api(`/organizations/${orgAId}/members`, {
        method: "POST",
        token: admin.token,
        body: { email: member.email, role: "MEMBER" }
      })).status,
      201
    );
    assert.equal(
      (await api(`/organizations/${orgAId}/members`, {
        method: "POST",
        token: admin.token,
        body: { email: viewer.email, role: "VIEWER" }
      })).status,
      201
    );

    // Duplicate & unknown user
    assert.equal(
      (await api(`/organizations/${orgAId}/members`, {
        method: "POST",
        token: owner.token,
        body: { email: member.email, role: "MEMBER" }
      })).status,
      409
    );
    assert.equal(
      (await api(`/organizations/${orgAId}/members`, {
        method: "POST",
        token: owner.token,
        body: { email: "missing@orkiva.test", role: "MEMBER" }
      })).status,
      404
    );

    // Members list leaks no passwordHash
    const membersRes = await api(`/organizations/${orgAId}/members`, {
      token: viewer.token
    });
    assert.equal(membersRes.status, 200);
    assert.equal(membersRes.body.count, 4);
    assert.equal(JSON.stringify(membersRes.body).includes("passwordHash"), false);

    // RBAC & escalation guards
    assert.equal(
      (await api(`/organizations/${orgAId}/members/${member.id}`, {
        method: "PATCH",
        token: admin.token,
        body: { role: "OWNER" }
      })).status,
      403
    );
    assert.equal(
      (await api(`/organizations/${orgAId}/members/${owner.id}`, {
        method: "DELETE",
        token: admin.token
      })).status,
      403
    );
    assert.equal(
      (await api(`/organizations/${orgAId}`, {
        method: "PATCH",
        token: viewer.token,
        body: { name: "Blocked" }
      })).status,
      403
    );

    // Last-OWNER guard
    assert.equal(
      (await api(`/organizations/${orgAId}/members/${owner.id}`, {
        method: "PATCH",
        token: owner.token,
        body: { role: "ADMIN" }
      })).status,
      409
    );
    assert.equal(
      (await api(`/organizations/${orgAId}/members/${owner.id}`, {
        method: "DELETE",
        token: owner.token
      })).status,
      409
    );

    // Add second owner, then first can demote self; viewer self-leaves; empty org deletes
    assert.equal(
      (await api(`/organizations/${orgAId}/members`, {
        method: "POST",
        token: owner.token,
        body: { email: owner2.email, role: "OWNER" }
      })).status,
      201
    );
    assert.equal(
      (await api(`/organizations/${orgAId}/members/${owner.id}`, {
        method: "PATCH",
        token: owner.token,
        body: { role: "ADMIN" }
      })).status,
      200
    );
    assert.equal(
      (await api(`/organizations/${orgAId}/members/${viewer.id}`, {
        method: "DELETE",
        token: viewer.token
      })).status,
      200
    );
    assert.equal(
      (await api(`/organizations/${orgBId}`, {
        method: "DELETE",
        token: owner2.token
      })).status,
      200
    );
    createdOrgIds.splice(createdOrgIds.indexOf(orgBId), 1);
  });
});
