// Run only against a local server configured with a development database.
// Creates one disposable patient. No tokens or passwords are printed.
import { randomBytes, randomUUID } from "node:crypto";
import assert from "node:assert/strict";

const email = "test-" + randomUUID() + "@medrelay.test";
const password = randomBytes(24).toString("hex");
const next = randomBytes(24).toString("hex");
let count = 0;
async function check(label, method, path, status, body, token) {
  const response = await fetch("http://127.0.0.1:8000/api/v1/" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  assert.equal(response.status, status, label + " returned HTTP " + response.status);
  const result = await response.json();
  assert.equal(result.success, status < 400);
  assert.ok(!JSON.stringify(result).includes("passwordHash"));
  if (status === 200) assert.equal(response.headers.get("cache-control"), "no-store");
  if (status >= 400) assert.ok(Array.isArray(result.errors) && !result.data);
  console.log("PASS", ++count, label, status);
  return result.data;
}
const signIn = (pw, status = 200) =>
  check("Login", "POST", "auth/login", status, { email, password: pw });
const me = (token, status) => check("Profile", "GET", "users/me", status, undefined, token);
const refresh = (refreshToken, status) =>
  check("Refresh", "POST", "auth/refresh-token", status, { refreshToken });
const change = (token, currentPassword, newPassword, status) =>
  check(
    "Change password",
    "PATCH",
    "users/change-password",
    status,
    { currentPassword, newPassword },
    token,
  );

await check("Create temporary patient", "POST", "auth/register", 201, {
  name: "Session Test",
  email,
  password,
});
await signIn(next, 401);
await me(undefined, 401);
await me("invalid", 401);
const first = await signIn(password);
assert.ok(first.accessToken && first.refreshToken && first.user.role === "PATIENT");
assert.ok((await me(first.accessToken, 200)).email === email);
const second = await refresh(first.refreshToken, 200);
assert.ok(second.refreshToken !== first.refreshToken);
await me(first.accessToken, 401);
await me(second.accessToken, 200);
await refresh(first.refreshToken, 401);
await me(second.accessToken, 401);
await refresh(second.refreshToken, 401);
const third = await signIn(password);
await check("Logout", "POST", "auth/logout", 200, {}, third.accessToken);
await me(third.accessToken, 401);
await refresh(third.refreshToken, 401);
const a = await signIn(password);
const b = await signIn(password);
await change(a.accessToken, next, password, 401);
await change(a.accessToken, password, password, 400);
await change(a.accessToken, password, next, 200);
await me(a.accessToken, 401);
await me(b.accessToken, 401);
await refresh(b.refreshToken, 401);
await signIn(password, 401);
const last = await signIn(next);
await check("Final logout", "POST", "auth/logout", 200, {}, last.accessToken);
console.log("All", count, "authentication checks passed.");
