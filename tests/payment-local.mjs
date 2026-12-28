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
const path = "payments/checkout",
  id = randomUUID(),
  payload = { invoiceId: id };
try {
  await call("POST", "payments/webhook", 400, null, {});
  await call("GET", "payments/success", 200);
  await call("GET", "payments/cancel", 200);
  await call("POST", path, 401, null, payload);
  await call("GET", "payments/" + id, 401);
  await call("GET", "admin/payments", 401);
  const admin = (await login("admin@medrelay.test", env.SEED_ADMIN_PASSWORD)).accessToken;
  const patient = (await login("patient1@medrelay.test", env.SEED_PATIENT_1_PASSWORD)).accessToken;
  const driver = (await login("driver1@medrelay.test", env.SEED_DRIVER_1_PASSWORD)).accessToken;
  await call("POST", path, 403, admin, payload);
  await call("POST", path, 403, driver, payload);
  await call("POST", path, 400, patient, { ...payload, amountMinor: 1 });
  await call("POST", path, 404, patient, payload);
  await call("GET", "payments/" + id, 404, patient);
  await call("GET", "payments/" + id, 403, driver);
  await call("GET", "admin/payments", 403, patient);
  await call("GET", "admin/payments?limit=101", 400, admin);
  const result = await call("GET", "admin/payments?limit=2", 200, admin);
  assert.ok(Array.isArray(result.data) && result.data.length <= 2);
  for (const row of result.data)
    for (const key of ["idempotencyKey", "checkoutUrl", "checkoutSessionId", "paymentIntentId"])
      assert.ok(!(key in row));
} finally {
  for (const token of tokens) await call("POST", "auth/logout", 200, token, {});
}
console.log("All", count, "payment route checks passed.");
