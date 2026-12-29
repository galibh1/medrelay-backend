import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { loadEnvFile } from "node:process";
import { once } from "node:events";

loadEnvFile(".env");

assert.equal(process.env.NODE_ENV, "development", "Development environment required");

const allowedHosts = new Set([
  "ep-twilight-wildflower-bmnjtjt2.c-18.us-east-1.aws.neon.tech",
  "ep-twilight-wildflower-bmnjtjt2-pooler.c-18.us-east-1.aws.neon.tech",
]);

for (const key of ["DATABASE_URL", "DIRECT_URL"]) {
  const url = new URL(process.env[key]);

  assert.ok(allowedHosts.has(url.hostname), "Unexpected database endpoint. Test cancelled.");

  assert.equal(url.pathname, "/neondb");
}

const { prisma } = await import("../src/app/lib/prisma.ts");

const { createAuthToken, consumeAuthToken } =
  await import("../src/app/modules/auth/authToken.service.ts");

const { hashPassword } = await import("../src/app/utils/password.ts");

const { default: app } = await import("../src/app.ts");

const server = app.listen(0, "127.0.0.1");

await once(server, "listening");

const port = server.address().port;

const endpoint = `http://127.0.0.1:${port}/api/v1/auth/verify-email`;

const runId = randomUUID();
const createdUsers = [];

let passed = 0;

function pass(label) {
  passed += 1;
  console.log(`PASS ${passed} — ${label}`);
}

async function createPatient() {
  const email = `verification-${runId}-${randomUUID()}@medrelay.test`;

  const passwordHash = await hashPassword(randomBytes(24).toString("hex"));

  const user = await prisma.user.create({
    data: {
      name: "Disposable Verification Test",
      email,
      passwordHash,
      role: "PATIENT",
      isEmailVerified: false,
    },
    select: {
      id: true,
      email: true,
    },
  });

  createdUsers.push(user);

  return user;
}

async function issue(user, purpose = "VERIFY_EMAIL") {
  return prisma.$transaction(
    (tx) =>
      createAuthToken(tx, {
        userId: user.id,
        email: user.email,
        purpose,
      }),
    {
      maxWait: 10000,
      timeout: 15000,
    },
  );
}

async function verify(token) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ token }),
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });

  const body = await response.json();

  assert.ok(!JSON.stringify(body).includes(token), "Token exposed in response");

  assert.equal(body.success, response.status === 200);

  return response.status;
}

async function getUser(user) {
  return prisma.user.findUniqueOrThrow({
    where: { id: user.id },
    select: {
      isEmailVerified: true,
    },
  });
}

async function getRecord(user, purpose = "VERIFY_EMAIL") {
  return prisma.authToken.findUniqueOrThrow({
    where: {
      userId_purpose: {
        userId: user.id,
        purpose,
      },
    },
  });
}

try {
  console.log("========================================");
  console.log("MEDRELAY EMAIL SECURITY TESTS");
  console.log("Development database confirmed");
  console.log("========================================");

  const expiredUser = await createPatient();
  const expired = await issue(expiredUser);

  await prisma.authToken.update({
    where: {
      userId_purpose: {
        userId: expiredUser.id,
        purpose: "VERIFY_EMAIL",
      },
    },
    data: {
      expiresAt: new Date(Date.now() - 60000),
    },
  });

  assert.equal(await verify(expired.token), 400);

  pass("Expired token rejected");

  assert.equal((await getUser(expiredUser)).isEmailVerified, false);

  pass("Expired token leaves account unverified");

  assert.equal((await getRecord(expiredUser)).usedAt, null);

  pass("Expired token remains unconsumed");

  const concurrentUser = await createPatient();
  const concurrent = await issue(concurrentUser);

  const statuses = await Promise.all([verify(concurrent.token), verify(concurrent.token)]);

  statuses.sort((a, b) => a - b);

  console.log("Concurrent HTTP statuses:", statuses);

  assert.deepEqual(statuses, [200, 400]);

  pass("Concurrent redemption succeeds exactly once");

  assert.equal((await getUser(concurrentUser)).isEmailVerified, true);

  pass("Concurrent verification updates account");

  assert.ok((await getRecord(concurrentUser)).usedAt instanceof Date);

  pass("Successful token marked as consumed");

  assert.equal(await verify(concurrent.token), 400);

  pass("Consumed token cannot be reused");

  const purposeUser = await createPatient();

  const reset = await issue(purposeUser, "RESET_PASSWORD");

  assert.equal(await verify(reset.token), 400);

  pass("Password reset token rejected by email verification");

  assert.equal((await getUser(purposeUser)).isEmailVerified, false);

  pass("Wrong-purpose token leaves account unverified");

  const verification = await issue(purposeUser);

  await assert.rejects(
    prisma.$transaction((tx) => consumeAuthToken(tx, verification.token, "RESET_PASSWORD"), {
      maxWait: 10000,
      timeout: 15000,
    }),
    (error) => error?.statusCode === 400,
  );

  pass("Verification token rejected for password reset");

  assert.equal((await getRecord(purposeUser)).usedAt, null);

  pass("Wrong-purpose attempt preserves valid token");

  const replacementUser = await createPatient();

  const original = await issue(replacementUser);
  const replacement = await issue(replacementUser);

  assert.ok(original.token !== replacement.token);

  assert.equal(await verify(original.token), 400);

  pass("Replaced token invalidated");

  assert.equal(await verify(replacement.token), 200);

  pass("Replacement token accepted");

  const storageUser = await createPatient();
  const storageToken = await issue(storageUser);

  const stored = await getRecord(storageUser);

  assert.ok(stored.tokenHash !== storageToken.token);
  assert.ok(/^[a-f0-9]{64}$/.test(stored.tokenHash));

  pass("Database stores hashed token");

  assert.equal(await verify("invalid-format"), 400);

  pass("Malformed token rejected");

  console.log("========================================");
  console.log(`ALL ${passed} SECURITY CHECKS PASSED`);
  console.log("========================================");
} finally {
  try {
    await new Promise((resolve) => server.close(resolve));

    for (const user of createdUsers) {
      await prisma.user.deleteMany({
        where: {
          id: user.id,
          email: user.email,
          name: "Disposable Verification Test",
          role: "PATIENT",
        },
      });
    }

    const remaining = await prisma.user.count({
      where: {
        id: {
          in: createdUsers.map((user) => user.id),
        },
      },
    });

    assert.equal(remaining, 0);

    console.log("Disposable patient cleanup: PASSED");
    console.log("Remaining test patients:", remaining);
  } finally {
    await prisma.$disconnect();
  }
}
