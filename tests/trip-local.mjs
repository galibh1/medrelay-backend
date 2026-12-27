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
  const hospital = (
    await call("POST", "hospitals", 201, admin, {
      name: "Test " + id,
      address: "Synthetic destination",
      latitude: 23.8,
      longitude: 90.4,
    })
  ).data;
  cleanup.unshift(() => call("DELETE", "hospitals/" + hospital.id, 200, admin));
  const job = base + "/" + (await call("POST", base, 201, admin, payload)).data.id;
  const compete = async (endpoint, token, data) => {
    const results = await Promise.all(
      [1, 2].map(() => call("PATCH", endpoint, [200, 409], token, data)),
    );
    assert.equal(results.filter((r) => r.success).length, 1);
    return results.find((r) => r.success).data;
  };
  const trip = (await compete(job + "/accept", d, {})).trip;
  const t = "trips/" + trip.id;
  const advance = (status, code = 200, token = d) =>
    call("PATCH", t + "/status", code, token, { status });
  const destination = { hospitalId: hospital.id };
  await call("GET", t, 401);
  await call("GET", t, 404, other);
  await call("GET", t + "/history", 404, other);
  await call("GET", t, 200, admin);
  await call("GET", t, 200, p);
  await call("GET", "trips?page=0", 400, p);
  assert.equal((await call("GET", "trips", 200, d)).data[0].id, trip.id);
  await advance("COMPLETED", 409);
  await advance("EN_ROUTE_TO_PICKUP", 403, p);
  await advance("EN_ROUTE_TO_PICKUP", 404, other);
  await call("PATCH", t + "/hospital", 409, d, destination);
  await advance("EN_ROUTE_TO_PICKUP");
  await advance("ARRIVED_AT_PICKUP");
  await advance("PATIENT_PICKED_UP");
  await call("PATCH", path + "/cancel", 409, p, why);
  await advance("EN_ROUTE_TO_HOSPITAL", 409);
  await call("PATCH", t + "/hospital", 404, d, { hospitalId: randomUUID() });
  await call("PATCH", t + "/hospital", 200, d, destination);
  await call("DELETE", "hospitals/" + hospital.id, 409, admin);
  await advance("EN_ROUTE_TO_HOSPITAL");
  await advance("ARRIVED_AT_HOSPITAL");
  await call("PATCH", t + "/status", 400, d, { status: "COMPLETED", amountMinor: 1 });
  await compete(t + "/status", d, { status: "COMPLETED" });
  cleanup.pop();
  await advance("COMPLETED", 409);
  const final = (await call("GET", t, 200, p)).data;
  assert.equal(final.status, "COMPLETED");
  assert.ok(final.completedAt);
  assert.equal(final.invoice.amountMinor, 2000);
  assert.equal(final.invoice.currency, "USD");
  assert.equal(final.invoice.status, "UNPAID");
  assert.equal(final.invoice.tripId, trip.id);
  assert.ok(!("invoice" in (await call("GET", t, 200, d)).data));
  assert.deepEqual(
    (await call("GET", t + "/history", 200, p)).data.map((r) => r.status),
    [
      "ASSIGNED",
      "EN_ROUTE_TO_PICKUP",
      "ARRIVED_AT_PICKUP",
      "PATIENT_PICKED_UP",
      "EN_ROUTE_TO_HOSPITAL",
      "ARRIVED_AT_HOSPITAL",
      "COMPLETED",
    ],
  );
  for (const key of [job, path])
    assert.equal((await call("GET", key, 200, admin)).data.status, "COMPLETED");
  for (const key of ["drivers/" + profile.userId, "ambulances/" + ambulance.id])
    assert.equal((await call("GET", key, 200, admin)).data.status, "AVAILABLE");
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
console.log("All", count, "trip checks passed.");
