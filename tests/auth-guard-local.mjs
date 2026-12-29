// Local-only middleware tests. No external connections, SMTP or database access.
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import { createAuthGuard } from "../src/app/middleware/authGuard.ts";
import { globalErrorHandler } from "../src/app/middleware/globalErrorHandler.ts";
const app = express();
app.use("/api/v1", createAuthGuard());
app.use(express.json());
app.use((req, res) => res.sendStatus(req.query.fail ? 401 : 200));
app.use(globalErrorHandler);
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
async function check(path, status, malformed = false) {
  const r = await fetch("http://127.0.0.1:" + server.address().port + "/api/v1/" + path, {
    method: path.startsWith("users/") ? "PATCH" : "POST",
    headers: { "Content-Type": "application/json" },
    body: malformed ? "{" : "{}",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(r.status, status, path);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  if (status === 429) {
    assert.ok(Number(r.headers.get("retry-after")) > 0);
    assert.equal((await r.json()).success, false);
  } else await r.text();
}
try {
  await check("auth/forgot-password", 400, true);
  console.log("PASS malformed JSON remains private");
  for (const [path, max] of [
    ["auth/register", 10],
    ["auth/login", 20],
    ["auth/verify-email", 30],
    ["auth/refresh-token", 30],
    ["users/change-password", 10],
  ]) {
    const register = path === "auth/register";
    if (!register) await check(path, 200);
    for (let i = 0; i < max; i++)
      await check(path + (register ? "" : "?fail=1"), register ? 200 : 401);
    await check(path, 429);
    console.log("PASS", path, "limit and retry header");
  }
  await check("auth/logout", 200);
  console.log("PASS logout independent of route budgets");
} finally {
  server.close();
}
