import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { loadEnvFile } from "node:process";
loadEnvFile(".env");
assert.equal(process.env.NODE_ENV, "development");
for (const key of ["DATABASE_URL", "DIRECT_URL"]) {
  const url = new URL(process.env[key]);
  assert.ok(
    /^ep-twilight-wildflower-bmnjtjt2(-pooler)?\.c-18\.us-east-1\.aws\.neon\.tech$/.test(
      url.hostname,
    ) &&
      url.pathname === "/neondb" &&
      !url.searchParams.has("host") &&
      !url.searchParams.has("options"),
    "Unexpected database target",
  );
}
const { prisma } = await import("../src/app/lib/prisma.ts");
const { default: app } = await import("../src/app.ts");
const { hashPassword } = await import("../src/app/utils/password.ts");
const { createAuthToken } = await import("../src/app/modules/auth/authToken.service.ts");
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port + "/api/v1/";
const id = randomUUID(),
  email = "recovery-" + id + "@medrelay.test";
const secret = () => randomBytes(24).toString("hex");
const password = secret(),
  next = secret();
const where = { userId_purpose: { userId: id, purpose: "RESET_PASSWORD" } };
const row = () => prisma.authToken.findUnique({ where });
async function call(path, body, status, bearer, method = "POST") {
  const r = await fetch(base + path, {
    method,
    body: JSON.stringify(body),
    headers: {
      "Content-Type": "application/json",
      ...(bearer ? { Authorization: "Bearer " + bearer } : {}),
    },
    redirect: "error",
    signal: AbortSignal.timeout(45000),
  });
  const data = await r.json();
  if (status) assert.equal(r.status, status, path);
  assert.equal(data.success, r.ok);
  assert.ok(!JSON.stringify(data).includes("passwordHash"));
  if (body?.token) assert.ok(!JSON.stringify(data).includes(body.token));
  return { status: r.status, data };
}
const forgot = async (address = email) =>
  (await call("auth/forgot-password", { email: address }, 200)).data;
const reset = (token, newPassword = next, status = 400) =>
  call("auth/reset-password", { token, newPassword }, status);
const issue = async (purpose = "RESET_PASSWORD") =>
  (
    await prisma.$transaction((tx) => createAuthToken(tx, { userId: id, email, purpose }), {
      timeout: 15000,
    })
  ).token;
const login = async (pw, status = 200) =>
  (await call("auth/login", { email, password: pw }, status)).data.data;
let created = false;
try {
  const passwordHash = await hashPassword(password);
  await prisma.user.create({
    data: {
      id,
      email,
      name: "Recovery Test",
      passwordHash: null,
      role: "PATIENT",
      isEmailVerified: true,
    },
  });
  created = true;
  const generic = await forgot("unknown-" + id + "@medrelay.test");
  assert.deepEqual(Object.keys(generic).sort(), ["message", "success"]);
  for (const fields of [
    { passwordHash: null },
    { passwordHash, isEmailVerified: false },
    { isEmailVerified: true, status: "SUSPENDED" },
    { status: "ACTIVE", deletedAt: new Date() },
  ]) {
    await prisma.user.update({ where: { id }, data: fields });
    assert.deepEqual(await forgot(), generic);
    assert.ok(!(await row()));
  }
  console.log("PASS unknown, passwordless, unverified, suspended and deleted accounts");
  await prisma.user.update({ where: { id }, data: { deletedAt: null } });
  assert.deepEqual(await forgot(), generic);
  const initial = await row();
  assert.ok(
    initial &&
      initial.expiresAt - initial.createdAt > 840000 &&
      initial.expiresAt - initial.createdAt < 960000,
  );
  assert.deepEqual(await forgot(), generic);
  assert.ok((await row()).tokenHash === initial.tokenHash);
  await prisma.authToken.update({ where, data: { createdAt: new Date(Date.now() - 120000) } });
  assert.deepEqual(await forgot(), generic);
  assert.ok((await row()).tokenHash !== initial.tokenHash);
  console.log("PASS generic response, expiry window, cooldown and reissue");
  await reset("bad");
  await reset(randomBytes(32).toString("base64url"));
  await reset(await issue("VERIFY_EMAIL"));
  const expired = await issue();
  await prisma.authToken.update({ where, data: { expiresAt: new Date(Date.now() - 10000) } });
  await reset(expired);
  const token = await issue();
  await reset(token, "short");
  await reset(token, password);
  assert.ok(!(await row()).usedAt);
  console.log(
    "PASS malformed, unknown, wrong-purpose and expired codes, weak and reused passwords",
  );
  const a = await login(password),
    b = await login(password);
  const results = await Promise.all([reset(token, next, 0), reset(token, next, 0)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 400]);
  assert.ok((await row()).usedAt);
  await reset(token, secret());
  await login(password, 401);
  for (const session of [a, b]) {
    await call("users/me", undefined, 401, session.accessToken, "GET");
    await call("auth/refresh-token", { refreshToken: session.refreshToken }, 401);
  }
  const current = await login(next);
  console.log("PASS simultaneous reset, replay, password replacement and both sessions revoked");
  const stale = await issue();
  const changed = secret();
  await call(
    "users/change-password",
    { currentPassword: next, newPassword: changed },
    200,
    current.accessToken,
    "PATCH",
  );
  assert.ok((await row()).usedAt);
  await reset(stale, secret());
  const last = await login(changed);
  console.log("PASS signed-in password change invalidates outstanding reset code");
  await call("auth/logout", {}, 200, last.accessToken);
  const fresh = await login(changed);
  const rotated = (await call("auth/refresh-token", { refreshToken: fresh.refreshToken }, 200)).data
    .data;
  await call("auth/refresh-token", { refreshToken: fresh.refreshToken }, 401);
  await call("users/me", undefined, 401, rotated.accessToken, "GET");
  const events = await prisma.auditLog.findMany({ where: { entityType: "User", entityId: id } });
  const expected = {
    LOGIN_SUCCESS: 5,
    LOGOUT: 1,
    PASSWORD_CHANGED: 1,
    PASSWORD_RESET_REQUESTED: 2,
    PASSWORD_RESET_COMPLETED: 1,
    REFRESH_TOKEN_REUSE_DETECTED: 1,
  };
  assert.equal(events.length, 11);
  for (const [action, n] of Object.entries(expected)) {
    const rows = events.filter((r) => r.action === action);
    assert.equal(rows.length, n, action);
    for (const event of rows) {
      assert.equal(event.metadata, null);
      assert.equal(
        event.actorId,
        ["LOGIN_SUCCESS", "LOGOUT", "PASSWORD_CHANGED"].includes(action) ? id : null,
      );
    }
  }
  console.log("PASS recovery, login, logout, password change and replay audit counts and privacy");
} finally {
  server.close();
  try {
    if (created) {
      await prisma.$transaction(
        async (tx) => {
          const owner = await tx.user.findFirst({
            where: { id, email, role: "PATIENT" },
            select: { id: true },
          });
          assert.ok(owner);
          await tx.auditLog.deleteMany({
            where: { entityType: "User", entityId: id, OR: [{ actorId: id }, { actorId: null }] },
          });
          await tx.refreshSession.deleteMany({ where: { userId: id } });
          await tx.user.delete({ where: { id } });
        },
        { timeout: 15000 },
      );
      assert.ok(!(await row()));
      console.log("PASS disposable account cleanup");
    }
  } finally {
    await prisma.$disconnect();
  }
}
