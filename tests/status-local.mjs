import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { randomUUID } from "node:crypto";
const password = parseEnv(readFileSync(".env.seed", "utf8")).SEED_ADMIN_PASSWORD;
assert.ok(password);
const patient = { email: "status-" + randomUUID() + "@medrelay.test", password: randomUUID() };
let count = 0;
async function call(path, code, body, token, method = "POST") {
  const r = await fetch("http://127.0.0.1:8000/api/v1/" + path, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
  });
  assert.equal(r.status, code, path + " returned " + r.status);
  const json = await r.json();
  assert.equal(json.success, code < 400);
  console.log("PASS", ++count, method, path, code);
  return json.data;
}
const admin = await call("auth/login", 200, { email: "admin@medrelay.test", password });
try {
  const { id } = await call("auth/register", 201, { ...patient, name: "Status Test" });
  const first = await call("auth/login", 200, patient);
  const patch = (status, code, token = admin.accessToken, target = id) =>
    call("admin/users/" + target + "/status", code, { status }, token, "PATCH");
  await patch("SUSPENDED", 401, null);
  await patch("SUSPENDED", 403, first.accessToken);
  await patch("SUSPENDED", 403, admin.accessToken, admin.user.id);
  await patch("UNKNOWN", 400);
  await patch("INACTIVE", 404, admin.accessToken, randomUUID());
  assert.equal((await patch("SUSPENDED", 200)).status, "SUSPENDED");
  await call("users/me", 401, undefined, first.accessToken, "GET");
  await call("auth/login", 401, patient);
  await patch("ACTIVE", 200);
  await call("users/me", 401, undefined, first.accessToken, "GET");
  await call("auth/refresh-token", 401, { refreshToken: first.refreshToken });
  const fresh = await call("auth/login", 200, patient);
  await call("auth/logout", 200, {}, fresh.accessToken);
} finally {
  await call("auth/logout", 200, {}, admin.accessToken);
}
console.log("All", count, "status checks passed.");
