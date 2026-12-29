// Service-level test with synthetic identities. No Google requests or real emails.
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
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
const { AuthService } = await import("../src/app/modules/auth/auth.service.ts");
const { googleLogin } = await import("../src/app/modules/auth/session.service.ts");
const { resendVerification } =
  await import("../src/app/modules/auth/resendVerification.service.ts");
const { createAuthToken } = await import("../src/app/modules/auth/authToken.service.ts");
const { auditAuth } = await import("../src/app/modules/auth/authAudit.ts");
const suffix = randomUUID() + "@medrelay.test";
const accounts = [];
async function check(user, actions) {
  const rows = await prisma.auditLog.findMany({ where: { entityType: "User", entityId: user.id } });
  assert.deepEqual(rows.map((r) => r.action).sort(), actions.sort());
  for (const r of rows) {
    assert.equal(r.metadata, null);
    assert.equal(r.actorId, r.action === "GOOGLE_LOGIN_SUCCESS" ? user.id : null);
  }
}
try {
  const u = await AuthService.register({
    email: "audit-" + suffix,
    password: randomBytes(24).toString("hex"),
    name: "Audit Test",
  });
  accounts.push(u);
  await check(u, ["PATIENT_REGISTERED"]);
  const rollback = new Error("intentional rollback");
  await assert.rejects(
    prisma.$transaction(async (tx) => {
      await auditAuth(tx, "EMAIL_VERIFIED", u.id);
      throw rollback;
    }),
    (err) => err === rollback,
  );
  await check(u, ["PATIENT_REGISTERED"]);
  console.log("PASS registration audit and transaction rollback");
  await prisma.authToken.update({
    where: { userId_purpose: { userId: u.id, purpose: "VERIFY_EMAIL" } },
    data: { createdAt: new Date(Date.now() - 120000) },
  });
  await resendVerification(u.email);
  await resendVerification(u.email);
  const { token } = await prisma.$transaction((tx) =>
    createAuthToken(tx, { userId: u.id, email: u.email, purpose: "VERIFY_EMAIL" }),
  );
  await AuthService.verifyEmail(token);
  await assert.rejects(AuthService.verifyEmail(token), (e) => e.statusCode === 400);
  await check(u, ["PATIENT_REGISTERED", "VERIFICATION_EMAIL_REISSUED", "EMAIL_VERIFIED"]);
  console.log("PASS verification and reissue counts, cooldown and replay");
  const subject = randomUUID();
  const { user } = await googleLogin(subject, "oauth-" + suffix, "Audit Test");
  accounts.push(user);
  await googleLogin(subject, user.email, "Audit Test");
  await check(user, ["PATIENT_REGISTERED", "GOOGLE_LOGIN_SUCCESS", "GOOGLE_LOGIN_SUCCESS"]);
  console.log("PASS Google service registration once and login twice");
} finally {
  try {
    await prisma.$transaction(
      async (tx) => {
        for (const u of accounts) {
          assert.ok(u.email.endsWith(suffix));
          const exists = await tx.user.findFirst({
            where: { id: u.id, email: u.email, role: "PATIENT" },
            select: { id: true },
          });
          assert.ok(exists);
          await tx.auditLog.deleteMany({
            where: {
              entityType: "User",
              entityId: u.id,
              OR: [{ actorId: u.id }, { actorId: null }],
            },
          });
          await tx.refreshSession.deleteMany({ where: { userId: u.id } });
          await tx.oAuthAccount.deleteMany({ where: { userId: u.id } });
          await tx.user.delete({ where: { id: u.id } });
        }
      },
      { timeout: 20000 },
    );
    console.log("PASS disposable audit account cleanup");
  } finally {
    await prisma.$disconnect();
  }
}
