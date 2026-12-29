import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { loadEnvFile } from "node:process";
import { once } from "node:events";

loadEnvFile(".env");

assert.equal(process.env.NODE_ENV, "development");

const allowedHosts = new Set([
  "ep-twilight-wildflower-bmnjtjt2.c-18.us-east-1.aws.neon.tech",
  "ep-twilight-wildflower-bmnjtjt2-pooler.c-18.us-east-1.aws.neon.tech",
]);

for (const key of ["DATABASE_URL", "DIRECT_URL"]) {
  const url = new URL(process.env[key]);

  assert.ok(allowedHosts.has(url.hostname), "Unexpected database endpoint");

  assert.equal(url.pathname, "/neondb");
}

const { prisma } = await import("../src/app/lib/prisma.ts");

const { createAuthToken } = await import("../src/app/modules/auth/authToken.service.ts");

const { hashPassword } = await import("../src/app/utils/password.ts");

const { default: app } = await import("../src/app.ts");

const server = app.listen(0, "127.0.0.1");

await once(server, "listening");

const port = server.address().port;

const base = `http://127.0.0.1:${port}/api/v1/auth`;

const email = `resend-${randomUUID()}@medrelay.test`;

let user;
let passed = 0;

function pass(label) {
  passed += 1;
  console.log(`PASS ${passed} — ${label}`);
}

async function request(path, body) {
  const response = await fetch(`${base}/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });

  return {
    status: response.status,
    body: await response.json(),
  };
}

async function resend(address) {
  return request("resend-verification", {
    email: address,
  });
}

async function getToken() {
  return prisma.authToken.findUniqueOrThrow({
    where: {
      userId_purpose: {
        userId: user.id,
        purpose: "VERIFY_EMAIL",
      },
    },
  });
}

async function expireCooldown() {
  await prisma.authToken.update({
    where: {
      userId_purpose: {
        userId: user.id,
        purpose: "VERIFY_EMAIL",
      },
    },
    data: {
      createdAt: new Date(Date.now() - 120000),
    },
  });
}

try {
  console.log("========================================");
  console.log("MEDRELAY RESEND SECURITY TESTS");
  console.log("Development database confirmed");
  console.log("========================================");

  user = await prisma.user.create({
    data: {
      name: "Disposable Resend Test",
      email,
      passwordHash: await hashPassword(randomBytes(24).toString("hex")),
      role: "PATIENT",
      isEmailVerified: false,
    },
    select: {
      id: true,
      email: true,
    },
  });

  const original = await prisma.$transaction(
    (tx) =>
      createAuthToken(tx, {
        userId: user.id,
        email,
        purpose: "VERIFY_EMAIL",
      }),
    {
      maxWait: 10000,
      timeout: 15000,
    },
  );

  const initial = await getToken();

  const unknown = await resend(`unknown-${randomUUID()}@medrelay.test`);

  assert.equal(unknown.status, 200);
  assert.equal(unknown.body.success, true);

  pass("Unknown account receives generic response");

  const immediate = await resend(email);

  assert.equal(immediate.status, 200);
  assert.deepEqual(immediate.body, unknown.body);

  pass("Existing and unknown account responses match");

  const cooldown = await getToken();

  assert.ok(cooldown.tokenHash === initial.tokenHash);

  pass("Immediate resend blocked by cooldown");

  assert.equal(cooldown.createdAt.getTime(), initial.createdAt.getTime());

  pass("Blocked resend preserves issuance time");

  await expireCooldown();

  const eligible = await resend(email);

  assert.equal(eligible.status, 200);
  assert.deepEqual(eligible.body, unknown.body);

  pass("Eligible resend returns generic response");

  const replaced = await getToken();

  assert.ok(replaced.tokenHash !== initial.tokenHash);

  pass("New token issued after cooldown");

  assert.equal(replaced.usedAt, null);

  pass("Replacement token is unused");

  const oldCode = await request("verify-email", {
    token: original.token,
  });

  assert.equal(oldCode.status, 400);

  pass("Previous verification code rejected");

  await expireCooldown();

  const before = await getToken();

  const concurrent = await Promise.all([resend(email), resend(email)]);

  assert.equal(concurrent[0].status, 200);
  assert.equal(concurrent[1].status, 200);

  assert.deepEqual(concurrent[0].body, unknown.body);
  assert.deepEqual(concurrent[1].body, unknown.body);

  pass("Concurrent requests return consistent responses");

  const after = await getToken();

  assert.ok(after.tokenHash !== before.tokenHash);

  pass("Concurrent requests produce a replacement token");

  const count = await prisma.authToken.count({
    where: {
      userId: user.id,
      purpose: "VERIFY_EMAIL",
    },
  });

  assert.equal(count, 1);

  pass("Exactly one verification token record exists");

  await resend(email);

  const repeated = await getToken();

  assert.ok(repeated.tokenHash === after.tokenHash);

  pass("Cooldown enforced after concurrent requests");

  await prisma.user.update({
    where: { id: user.id },
    data: { isEmailVerified: true },
  });

  await expireCooldown();

  const verifiedBefore = await getToken();

  const verifiedResponse = await resend(email);

  assert.equal(verifiedResponse.status, 200);
  assert.deepEqual(verifiedResponse.body, unknown.body);

  const verifiedAfter = await getToken();

  assert.ok(verifiedAfter.tokenHash === verifiedBefore.tokenHash);

  pass("Verified account cannot obtain another token");

  const invalid = await resend("invalid-email");

  assert.equal(invalid.status, 400);

  pass("Malformed email rejected");

  assert.ok(!JSON.stringify(eligible.body).includes("tokenHash"));

  assert.ok(!JSON.stringify(eligible.body).includes(original.token));

  pass("Sensitive token fields absent from resend response");

  console.log("========================================");
  console.log(`ALL ${passed} RESEND CHECKS PASSED`);
  console.log("========================================");
} finally {
  try {
    await new Promise((resolve) => server.close(resolve));

    if (user) {
      await prisma.user.deleteMany({
        where: {
          id: user.id,
          email,
          name: "Disposable Resend Test",
          role: "PATIENT",
        },
      });

      const remaining = await prisma.user.count({
        where: { id: user.id },
      });

      assert.equal(remaining, 0);

      console.log("Disposable patient cleanup: PASSED");
      console.log("Remaining test patients:", remaining);
    }
  } finally {
    await prisma.$disconnect();
  }
}
