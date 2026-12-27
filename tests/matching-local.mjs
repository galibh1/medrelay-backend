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
const id = randomUUID(),
  on = { status: "AVAILABLE" };
const admin = (await login("admin@medrelay.test", env.SEED_ADMIN_PASSWORD)).accessToken;
const cleanup = [];
try {
  const email = "matching-" + id + "@medrelay.test",
    password = randomUUID() + "Ab9!";
  await call("POST", "auth/register", 201, null, { name: "Matching Test", email, password });
  const p = (await login(email, password)).accessToken;
  const path = h + "/" + (await call("POST", h, 201, p, body)).data.id;
  cleanup.push(() => call("PATCH", path + "/cancel", 200, admin, { reason: "Test complete" }));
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
  cleanup.push(() =>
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
  cleanup.push(() =>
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
  const rows = await matches();
  assert.equal(rows.find(ours)?.distanceKm, 0);
  assert.ok(
    rows.every(
      (r, i) =>
        r.type === "BASIC" && r.distanceKm >= 0 && (!i || rows[i - 1].distanceKm <= r.distanceKm),
    ),
  );
  assert.equal((await call("GET", url + "?limit=1", 200, admin)).data.length, 1);
  assert.equal((await call("GET", path, 200, admin)).data.status, "PRIORITIZED");
  await call("PATCH", "drivers/me/availability", 200, d, { status: "OFFLINE" });
  assert.ok(!(await matches()).some(ours));
  await cleanup[0]();
  cleanup.shift();
  await call("GET", url, 409, admin);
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
console.log("All", count, "matching checks passed.");
