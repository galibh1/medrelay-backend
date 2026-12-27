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
const id = randomUUID();
const loc = "drivers/me/location",
  avail = "drivers/me/availability",
  jobs = "drivers/me/assignments";
const on = { status: "AVAILABLE" };
try {
  await call("GET", "drivers", 401);
  const a = (await login("admin@medrelay.test", env.SEED_ADMIN_PASSWORD)).accessToken;
  const patient = (await login("patient1@medrelay.test", env.SEED_PATIENT_1_PASSWORD)).accessToken;
  const other = await login("driver1@medrelay.test", env.SEED_DRIVER_1_PASSWORD);
  await call("GET", "drivers", 403, patient);
  await call("GET", jobs, 403, a);
  const ambulance = (
    await call("POST", "ambulances", 201, a, { registration: "DT-" + id, type: "BASIC", ...on })
  ).data;
  const body = {
    name: "Test Driver",
    email: "driver-" + id + "@medrelay.test",
    password: randomUUID(),
    licenseNumber: "T-" + id,
    ambulanceId: ambulance.id,
  };
  await call("POST", "drivers", 403, other.accessToken, body);
  await call("POST", "drivers", 400, a, { ...body, role: "ADMIN" });
  const { data } = await call("POST", "drivers", 201, a, body);
  assert.equal(data.status, "OFFLINE");
  assert.equal(data.ambulanceId, ambulance.id);
  await call("POST", "drivers", 409, a, {
    ...body,
    email: "other-" + body.email,
    licenseNumber: "X-" + id,
  });
  const list = await call("GET", "drivers?search=" + id + "&limit=1&status=OFFLINE", 200, a);
  assert.equal(list.meta.total, 1);
  assert.equal(list.data[0].userId, data.userId);
  await call("GET", "drivers?limit=0", 400, a);
  const path = "drivers/" + data.userId;
  await call("GET", path, 200, a);
  await call("GET", path, 403, other.accessToken);
  const d = (await login(body.email, body.password)).accessToken;
  await call("GET", path, 200, d);
  await call("GET", "drivers", 403, d);
  await call("PATCH", avail, 409, d, on);
  await call("PATCH", avail, 400, d, { status: "ON_TRIP" });
  await call("PATCH", loc, 400, d, { latitude: 91, longitude: 12 });
  await call("PATCH", loc, 400, d, { latitude: 10, longitude: 181 });
  const gps = { latitude: 23.81, longitude: 90.41 };
  await call("PATCH", loc, 400, d, { ...gps, userId: other.user.id });
  assert.equal((await call("PATCH", loc, 200, d, gps)).data.latitude, gps.latitude);
  assert.equal((await call("PATCH", avail, 200, d, on)).data.status, "AVAILABLE");
  assert.equal((await call("GET", jobs, 200, d)).meta.total, 0);
  await call("GET", jobs + "?driverId=" + other.user.id, 400, d);
  await call("PATCH", avail, 200, d, { status: "OFFLINE" });
  await call("PATCH", "admin/users/" + data.userId + "/status", 200, a, { status: "INACTIVE" });
  tokens.pop();
  await call("GET", jobs, 401, d);
  await call("PATCH", "ambulances/" + ambulance.id, 200, a, { status: "INACTIVE" });
} finally {
  for (const t of tokens) await call("POST", "auth/logout", 200, t, {});
}
console.log("All", count, "driver checks passed.");
