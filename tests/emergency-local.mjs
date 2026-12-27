import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
const env = parseEnv(readFileSync(".env.seed", "utf8"));
let count = 0;
const tokens = [];
async function call(method, path, code, token, body) {
  const r = await fetch("http://127.0.0.1:8000/api/v1/" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  assert.equal(r.status, code, path + " returned " + r.status);
  const j = await r.json();
  assert.equal(j.success, code < 400);
  assert.ok(!JSON.stringify(j).includes("passwordHash"));
  console.log("PASS", ++count, method, path, code);
  return j;
}
async function login(email, password) {
  assert.ok(password);
  const { data } = await call("POST", "auth/login", 200, null, { email, password });
  tokens.push(data.accessToken);
  return data;
}
const h = "emergencies",
  body = {
    pickupAddress: "Synthetic pickup, Dhaka",
    latitude: 23.78,
    longitude: 90.41,
    contactNumber: "+8801700000001",
    description: "Synthetic training scenario",
    requiredType: "BASIC",
  };
try {
  await call("GET", h, 401);
  const a = (await login("admin@medrelay.test", env.SEED_ADMIN_PASSWORD)).accessToken;
  const other = (await login("patient1@medrelay.test", env.SEED_PATIENT_1_PASSWORD)).accessToken;
  const d = (await login("driver1@medrelay.test", env.SEED_DRIVER_1_PASSWORD)).accessToken;
  const email = "incident-" + randomUUID() + "@medrelay.test",
    password = randomUUID() + "Ab9!";
  await call("POST", "auth/register", 201, null, { name: "Emergency Test", email, password });
  const { user, accessToken: p } = await login(email, password);
  await call("POST", h, 403, a, body);
  await call("POST", h, 403, d, body);
  await call("GET", h, 403, p);
  await call("POST", h, 400, p, { ...body, latitude: -91 });
  await call("POST", h, 400, p, { ...body, priority: "LOW" });
  await call("POST", h, 400, p, { ...body, patientId: user.id });
  const row = (await call("POST", h, 201, p, body)).data;
  assert.equal(row.status, "PENDING");
  assert.equal(row.priority, null);
  assert.equal(row.patientId, user.id);
  const path = h + "/" + row.id,
    pr = path + "/priority",
    cancel = path + "/cancel",
    high = { priority: "HIGH" };
  await call("POST", h, 409, p, body);
  assert.equal((await call("GET", h + "/me", 200, p)).data[0].id, row.id);
  await call("GET", path, 404, other);
  await call("GET", path, 403, d);
  await call("GET", path, 200, a);
  await call("PATCH", cancel, 404, other, {});
  await call("PATCH", pr, 403, p, high);
  await call("PATCH", pr, 400, a, { priority: "URGENT" });
  assert.equal((await call("PATCH", pr, 200, a, high)).data.status, "PRIORITIZED");
  await call("PATCH", pr, 409, a, high);
  await call("GET", h + "?status=PRIORITIZED&priority=HIGH", 200, a);
  await call("GET", h + "?limit=101", 400, a);
  await call("PATCH", cancel, 400, a, {});
  assert.equal((await call("PATCH", cancel, 200, p, {})).data.status, "CANCELLED");
  await call("PATCH", cancel, 409, p, {});
  await call("PATCH", pr, 409, a, high);
  const second = (await call("POST", h, 201, p, body)).data;
  await call("PATCH", h + "/" + second.id + "/cancel", 200, a, { reason: "Test completed" });
} finally {
  for (const t of tokens) await call("POST", "auth/logout", 200, t, {});
}
console.log("All", count, "emergency checks passed.");
