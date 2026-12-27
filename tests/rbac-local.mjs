import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
const passwords = parseEnv(readFileSync(".env.seed", "utf8"));
let passed = 0;
async function call(path, status, token, body) {
  const response = await fetch("http://127.0.0.1:8000/api/v1/" + path, {
    method: body ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, status, path + " returned " + response.status);
  const json = await response.json();
  assert.equal(json.success, status === 200);
  if (path.startsWith("admin/")) assert.equal(response.headers.get("cache-control"), "no-store");
  if (status >= 400) assert.ok(!json.data && Array.isArray(json.errors));
  console.log("PASS", ++passed, path, status);
  return json;
}
await call("admin/users", 401);
await call("admin/users", 401, "invalid");
for (const [account, key, role] of [
  ["patient1", "PATIENT_1", "PATIENT"],
  ["driver1", "DRIVER_1", "DRIVER"],
  ["admin", "ADMIN", "ADMIN"],
]) {
  const password = passwords["SEED_" + key + "_PASSWORD"];
  assert.ok(password, "Missing seed password for " + account);
  const { data } = await call("auth/login", 200, null, {
    email: account + "@medrelay.test",
    password,
  });
  const token = data.accessToken;
  try {
    assert.ok(token && data.user.role === role);
    if (role !== "ADMIN") {
      await call("admin/users?role=ADMIN", 403, token);
      continue;
    }
    const first = await call("admin/users?limit=2", 200, token);
    assert.equal(first.data.length, 2);
    assert.equal(first.meta.totalPages, Math.ceil(first.meta.total / 2));
    const second = await call("admin/users?page=2&limit=2", 200, token);
    assert.ok(
      second.data.length === 2 && second.data.every((u) => !first.data.some((v) => v.id === u.id)),
    );
    for (const u of first.data)
      assert.deepEqual(Object.keys(u).sort(), [
        "createdAt",
        "email",
        "id",
        "isEmailVerified",
        "name",
        "role",
        "status",
      ]);
    const filtered = await call(
      "admin/users?role=DRIVER&status=ACTIVE&search=DRIVER1%40MEDRELAY.TEST",
      200,
      token,
    );
    assert.ok(filtered.meta.total === 1 && filtered.data[0]?.email === "driver1@medrelay.test");
    for (const query of ["limit=101", "page=0", "role=ROOT", "status=UNKNOWN", "limit=1&limit=2"])
      await call("admin/users?" + query, 400, token);
  } finally {
    await call("auth/logout", 200, token, {});
  }
}
console.log("All", passed, "RBAC requests and assertions passed.");
