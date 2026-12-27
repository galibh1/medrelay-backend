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
  assert.ok([code].flat().includes(r.status), path + " returned " + r.status);
  code = r.status;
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
const id = randomUUID(),
  on = { status: "AVAILABLE" };
const admin = (await login("admin@medrelay.test", env.SEED_ADMIN_PASSWORD)).accessToken;
const cleanup = [];
try {
  const email = "matching-" + id + "@medrelay.test",
    password = randomUUID() + "Ab9!";
  await call("POST", "auth/register", 201, null, { name: "Dispatch Test", email, password });
  const p = (await login(email, password)).accessToken;
  const path = h + "/" + (await call("POST", h, 201, p, body)).data.id;
  cleanup.unshift(() => call("PATCH", path + "/cancel", 200, admin, { reason: "Test complete" }));
  const url = path + "/recommendations";
  await call("GET", url, 401);
  await call("GET", url, 403, p);
  await call("GET", url, 409, admin);
  await call("PATCH", path + "/priority", 200, admin, { priority: "HIGH" });
  await call("GET", url + "?limit=21", 400, admin);
  await call("GET", url + "?limit=1&limit=2", 400, admin);
  await call("GET", h + "/" + randomUUID() + "/recommendations", 404, admin);
  const ambulance = (
    await call("POST", "ambulances", 201, admin, { registration: "MT-" + id, type: "BASIC", ...on })
  ).data;
  cleanup.unshift(() =>
    call("PATCH", "ambulances/" + ambulance.id, 200, admin, { status: "INACTIVE" }),
  );
  const driver = {
    name: "Test Driver",
    email: "matchdriver-" + id + "@medrelay.test",
    password: randomUUID(),
    licenseNumber: "M-" + id,
    ambulanceId: ambulance.id,
  };
  const profile = (await call("POST", "drivers", 201, admin, driver)).data;
  cleanup.unshift(() =>
    call("PATCH", "admin/users/" + profile.userId + "/status", 200, admin, { status: "INACTIVE" }),
  );
  const d = (await login(driver.email, driver.password)).accessToken;
  tokens.pop();
  await call("GET", url, 403, d);
  const matches = async () => (await call("GET", url + "?limit=20", 200, admin)).data;
  const ours = (r) => r.ambulanceId === ambulance.id;
  assert.ok(!(await matches()).some(ours));
  await call("PATCH", "drivers/me/location", 200, d, {
    latitude: body.latitude,
    longitude: body.longitude,
  });
  await call("PATCH", "drivers/me/availability", 200, d, on);
  const base = "dispatches",
    payload = {
      driverId: profile.userId,
      ambulanceId: ambulance.id,
      emergencyId: path.split("/")[1],
    };
  const why = { reason: "Synthetic test release" };
  await call("POST", base, 401, null, payload);
  await call("POST", base, 403, p, payload);
  await call("POST", base, 400, admin, { ...payload, status: "ACCEPTED" });
  await call("POST", base, 409, admin, { ...payload, ambulanceId: randomUUID() });
  const other = (await login("driver1@medrelay.test", env.SEED_DRIVER_1_PASSWORD)).accessToken;
  const race = async (first, second) => {
    const results = await Promise.all(
      [first, second].map((v) => call("POST", base, [201, 409], admin, v)),
    );
    assert.equal(results.filter((r) => r.success).length, 1);
    return base + "/" + results.find((r) => r.success).data.id;
  };
  const one = await race(payload, payload);
  await call("GET", one, 403, p);
  await call("GET", one, 404, other);
  await call("PATCH", one + "/accept", 404, other, {});
  assert.equal((await call("GET", one, 200, d)).data.status, "ASSIGNED");
  assert.equal((await call("GET", path, 200, admin)).data.status, "DISPATCHED");
  await call("PATCH", one + "/reject", 400, d, {});
  assert.equal((await call("PATCH", one + "/reject", 200, d, why)).data.status, "REJECTED");
  assert.equal((await call("GET", path, 200, admin)).data.status, "PRIORITIZED");
  await call("PATCH", one + "/accept", 409, d, {});
  const email2 = "second-" + id + "@medrelay.test";
  await call("POST", "auth/register", 201, null, { name: "Second Test", email: email2, password });
  const second = (await login(email2, password)).accessToken;
  const secondId = (await call("POST", h, 201, second, body)).data.id;
  const path2 = h + "/" + secondId;
  cleanup.push(() => call("PATCH", path2 + "/cancel", 200, admin, why));
  await call("PATCH", path2 + "/priority", 200, admin, { priority: "HIGH" });
  const two = await race(payload, { ...payload, emergencyId: secondId });
  await call("PATCH", two + "/withdraw", 403, d, why);
  assert.equal((await call("PATCH", two + "/withdraw", 200, admin, why)).data.status, "CANCELLED");
  for (const key of [path, path2])
    assert.equal((await call("GET", key, 200, admin)).data.status, "PRIORITIZED");
  const three = base + "/" + (await call("POST", base, 201, admin, payload)).data.id;
  const accepted = (await call("PATCH", three + "/accept", 200, d, {})).data;
  assert.equal(accepted.status, "ACCEPTED");
  assert.equal(accepted.trip.status, "ASSIGNED");
  assert.equal((await call("GET", path, 200, p)).data.status, "IN_PROGRESS");
  await call("PATCH", three + "/accept", 409, d, {});
  await call("PATCH", three + "/withdraw", 409, admin, why);
  await call("PATCH", path + "/cancel", 200, p, why);
  cleanup.splice(2, 1);
  assert.equal((await call("GET", three, 200, admin)).data.trip.status, "CANCELLED");
  assert.ok((await call("GET", path2 + "/recommendations?limit=20", 200, admin)).data.some(ours));
} finally {
  const results = [];
  for (const fn of cleanup.reverse())
    try {
      await fn();
    } catch (e) {
      results.push(e);
    }
  for (const t of tokens) await call("POST", "auth/logout", 200, t, {});
  assert.deepEqual(results, []);
}
console.log("All", count, "dispatch checks passed.");
