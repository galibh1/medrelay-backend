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
const h = "hospitals",
  name = "Lab " + randomUUID(),
  body = { name, address: "Dhaka test site", latitude: 23.7, longitude: 90.4 };
try {
  await call("GET", h, 401);
  const a = (await login("admin@medrelay.test", env.SEED_ADMIN_PASSWORD)).accessToken;
  const p = (await login("patient1@medrelay.test", env.SEED_PATIENT_1_PASSWORD)).accessToken;
  const d = (await login("driver1@medrelay.test", env.SEED_DRIVER_1_PASSWORD)).accessToken;
  await call("POST", h, 403, p, body);
  await call("POST", h, 400, a, { ...body, latitude: 91 });
  await call("POST", h, 400, a, { ...body, deletedAt: null });
  const row = (await call("POST", h, 201, a, body)).data;
  assert.equal(row.isActive, true);
  const path = h + "/" + row.id,
    q = h + "?limit=1&search=" + encodeURIComponent(name.toUpperCase());
  assert.equal((await call("GET", q, 200, p)).data[0].id, row.id);
  await call("GET", path, 200, d);
  await call("GET", h + "?limit=0", 400, a);
  await call("PATCH", path, 403, d, { isActive: false });
  await call("DELETE", path, 403, p);
  await call("PATCH", path, 400, a, {});
  await call("PATCH", path, 200, a, { isActive: false });
  await call("GET", path, 404, d);
  assert.equal((await call("GET", q, 200, p)).meta.total, 0);
  await call("GET", q + "&isActive=false", 403, p);
  assert.equal((await call("GET", q + "&isActive=false", 200, a)).meta.total, 1);
  await call("PATCH", path, 200, a, { isActive: true });
  await call("DELETE", path, 200, a);
  await call("GET", path, 404, a);
  await call("DELETE", path, 404, a);
} finally {
  for (const t of tokens) await call("POST", "auth/logout", 200, t, {});
}
console.log("All", count, "hospital checks passed.");
