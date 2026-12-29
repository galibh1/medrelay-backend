import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { loadEnvFile } from "node:process";
import { execFileSync } from "node:child_process";

loadEnvFile(".env");

assert.equal(process.env.NODE_ENV, "development", "Development environment required");

const allowedHosts = new Set([
  "ep-twilight-wildflower-bmnjtjt2.c-18.us-east-1.aws.neon.tech",
  "ep-twilight-wildflower-bmnjtjt2-pooler.c-18.us-east-1.aws.neon.tech",
]);

for (const key of ["DATABASE_URL", "DIRECT_URL"]) {
  const url = new URL(process.env[key]);

  assert.ok(allowedHosts.has(url.hostname), "Unexpected database endpoint");

  assert.equal(url.pathname, "/neondb");
}

const gmail = process.env.SMTP_USER;

assert.ok(gmail?.endsWith("@gmail.com"));

const prefix = gmail.split("@")[0].split("+")[0];

const email = `${prefix}+mrrecovery${Date.now()}@gmail.com`;

const originalPassword = randomBytes(24).toString("hex");
const newPassword = randomBytes(24).toString("hex");

const base = "http://127.0.0.1:8000/api/v1";

let passed = 0;

function pass(label) {
  passed += 1;
  console.log(`PASS ${passed} — ${label}`);
}

function readCode(label) {
  console.log("");
  console.log(label);
  console.log("Paste the code and press Enter.");
  console.log("Your input will remain hidden.");

  const code = execFileSync(
    "/bin/bash",
    ["-c", 'IFS= read -rs value </dev/tty || exit 1; printf "%s" "$value"'],
    {
      encoding: "utf8",
      stdio: ["inherit", "pipe", "inherit"],
    },
  ).trim();

  console.log("");

  if (!/^[A-Za-z0-9_-]{43}$/.test(code)) {
    throw new Error("Invalid code format");
  }

  return code;
}

async function request(method, path, expectedStatus, body, accessToken) {
  const response = await fetch(base + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(75000),
  });

  const result = await response.json();

  console.log(`${method} ${path} — HTTP ${response.status}`);

  assert.equal(response.status, expectedStatus, `Unexpected HTTP status for ${path}`);

  assert.equal(result.success, expectedStatus < 400);

  assert.ok(!JSON.stringify(result).includes("passwordHash"), "Password hash exposed");

  if (body?.token) {
    assert.ok(
      !JSON.stringify(result).includes(body.token),
      "Recovery or verification token exposed",
    );
  }

  return result;
}

async function main() {
  console.log("========================================");
  console.log("MEDRELAY REAL GMAIL RECOVERY TEST");
  console.log("========================================");

  const registration = await request("POST", "/auth/register", 201, {
    name: "MedRelay Gmail Recovery Test",
    email,
    password: originalPassword,
  });

  assert.equal(registration.data.isEmailVerified, false);

  pass("Patient registered");

  console.log("");
  console.log("Open Gmail and find:");
  console.log("Verify your email address | MedRelay");

  const verificationCode = readCode("ENTER EMAIL VERIFICATION CODE");

  await request("POST", "/auth/verify-email", 200, { token: verificationCode });

  pass("Email verified successfully");

  const firstLogin = await request("POST", "/auth/login", 200, {
    email,
    password: originalPassword,
  });

  const oldAccessToken = firstLogin.data.accessToken;
  const oldRefreshToken = firstLogin.data.refreshToken;

  assert.ok(oldAccessToken && oldRefreshToken);

  pass("Original password login successful");

  const profile = await request("GET", "/users/me", 200, undefined, oldAccessToken);

  assert.equal(profile.data.isEmailVerified, true);

  pass("Verified profile confirmed");

  await request("POST", "/auth/forgot-password", 200, { email });

  pass("Password recovery request accepted");

  console.log("");
  console.log("Open Gmail and find:");
  console.log("MedRelay | Reset your password");

  const resetCode = readCode("ENTER PASSWORD RESET CODE");

  await request("POST", "/auth/reset-password", 200, {
    token: resetCode,
    newPassword,
  });

  pass("Password reset successful");

  await request("POST", "/auth/reset-password", 400, {
    token: resetCode,
    newPassword: randomBytes(24).toString("hex"),
  });

  pass("Reset code reuse rejected");

  await request("POST", "/auth/login", 401, {
    email,
    password: originalPassword,
  });

  pass("Original password rejected");

  await request("GET", "/users/me", 401, undefined, oldAccessToken);

  pass("Previous access token rejected");

  await request("POST", "/auth/refresh-token", 401, {
    refreshToken: oldRefreshToken,
  });

  pass("Previous refresh token rejected");

  const newLogin = await request("POST", "/auth/login", 200, {
    email,
    password: newPassword,
  });

  pass("New password login successful");

  const newProfile = await request("GET", "/users/me", 200, undefined, newLogin.data.accessToken);

  assert.equal(newProfile.data.id, registration.data.id);

  pass("Original account identity preserved");

  await request("POST", "/auth/logout", 200, {}, newLogin.data.accessToken);

  pass("New session logged out");

  console.log("========================================");
  console.log(`ALL ${passed} GMAIL RECOVERY CHECKS PASSED`);
  console.log("========================================");
  console.log("Check Gmail for password change confirmation.");
  console.log("Test patient retained for database inspection.");
}

main().catch((error) => {
  console.error("RECOVERY TEST FAILED");

  if (error instanceof Error) {
    console.error(error.message);
  }

  process.exitCode = 1;
});
