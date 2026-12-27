import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
const seed = parseEnv(readFileSync(".env.seed", "utf8"));
let count = 0;
async function call(method, path, status, token, body) {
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
  assert.equal(response.status, status, method + " " + path + " returned " + response.status);
  const json = await response.json();
  assert.equal(json.success, status < 400);
  if (status >= 400) assert.ok(!json.data && Array.isArray(json.errors));
  console.log("PASS", ++count, method, path, status);
  return json;
}
const tokens = [];
async function login(name, key) {
  const password = seed["SEED_" + key + "_PASSWORD"];
  assert.ok(password);
  const { data } = await call("POST", "auth/login", 200, null, {
    email: name + "@medrelay.test",
    password,
  });
  tokens.push(data.accessToken);
  return data.accessToken;
}
const path = "ambulances";
const registration = "QA-" + randomUUID();
const body = { registration, type: "BASIC" };
try {
  await call("GET", path, 401);
  const admin = await login("admin", "ADMIN");
  const driver = await login("driver1", "DRIVER_1");
  const patient = await login("patient1", "PATIENT_1");
  await call("GET", path, 403, driver);
  await call("POST", path, 403, patient, body);
  await call("POST", path, 400, admin, { ...body, status: "ON_TRIP" });
  await call("POST", path, 400, admin, { ...body, type: "INVALID" });
  await call("GET", path + "?limit=101", 400, admin);
  const own = (await call("GET", path + "?search=MR-DEMO-001", 200, admin)).data.find(
    (a) => a.registration === "MR-DEMO-001",
  );
  assert.ok(own, "Expected seeded MR-DEMO-001");
  await call("GET", path + "/" + own.id, 200, driver);
  const { data } = await call("POST", path, 201, admin, body);
  assert.equal(data.registration, registration.toUpperCase());
  assert.equal(data.status, "INACTIVE");
  const url = path + "/" + data.id;
  await call("POST", path, 409, admin, {
    ...body,
    registration: " " + registration.toLowerCase() + " ",
  });
  await call("GET", url, 404, driver);
  await call("GET", url, 403, patient);
  await call("PATCH", url, 403, driver, { type: "ICU" });
  await call("DELETE", url, 403, patient);
  await call("GET", url, 200, admin);
  await call("PATCH", url, 400, admin, {});
  await call("PATCH", url, 400, admin, { status: "RESERVED" });
  await call("PATCH", url, 409, admin, { status: "MAINTENANCE" });
  await call("PATCH", url, 200, admin, { type: "ICU", status: "AVAILABLE" });
  const query = path + "?page=1&limit=1&type=ICU&status=AVAILABLE&search=" + registration;
  const result = await call("GET", query, 200, admin);
  assert.equal(result.meta.total, 1);
  assert.equal(result.data[0].id, data.id);
  await call("PATCH", url, 200, admin, { status: "MAINTENANCE" });
  await call("PATCH", url, 409, admin, { status: "INACTIVE" });
  await call("PATCH", url, 200, admin, { status: "AVAILABLE" });
  await call("DELETE", url, 200, admin);
  await call("GET", url, 404, admin);
  await call("DELETE", url, 404, admin);
  assert.equal((await call("GET", path + "?search=" + registration, 200, admin)).meta.total, 0);
  await call("POST", path, 409, admin, body);
} finally {
  for (const token of tokens) await call("POST", "auth/logout", 200, token, {});
}
console.log("All", count, "ambulance requests and assertions passed.");
