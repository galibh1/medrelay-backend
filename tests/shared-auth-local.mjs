import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import express from "express";
import { checkTarget } from "../src/scripts/auth-retention.ts";
process.loadEnvFile(".env");
checkTarget(process.env, []);
const { prisma } = await import("../src/app/lib/prisma.ts");
const { bucketKey, createSharedAuthGuard, takeSlot } =
  await import("../src/app/middleware/sharedAuthGuard.ts");
const group = randomUUID();
const keys = new Set();
const servers = [];
async function start(fail = false) {
  const app = express();
  app.use(
    createSharedAuthGuard(async (key, limit) => {
      if (fail) throw new Error("Simulated outage");
      const testKey = bucketKey(group + key, "127.0.0.1");
      keys.add(testKey);
      return takeSlot(testKey, limit);
    }),
  );
  app.use((_req, res) => res.sendStatus(204));
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}
async function post(origin, path = "register") {
  const r = await fetch(origin + "/auth/" + path, {
    method: "POST",
    signal: AbortSignal.timeout(30000),
  });
  await r.text();
  if (r.status === 429) assert.ok(Number(r.headers.get("retry-after")) > 0);
  return r.status;
}
try {
  assert.equal(bucketKey("x", "2001:db8::1"), bucketKey("x", "2001:db8::2"));
  assert.notEqual(bucketKey("x", "127.0.0.1"), bucketKey("x", "127.0.0.2"));
  const a = await start(),
    b = await start();
  const codes = await Promise.all(Array.from({ length: 16 }, (_, i) => post(i % 2 ? a : b)));
  assert.equal(codes.filter((c) => c === 204).length, 10);
  assert.equal(codes.filter((c) => c === 429).length, 6);
  console.log("PASS two routers, 10 allowed and 6 limited");
  const [key] = keys;
  assert.equal(keys.size, 1);
  assert.equal(await post(a, "login"), 204);
  assert.equal(await post(b), 429);
  await prisma.$executeRaw`UPDATE public.auth_rate_buckets SET "expiresAt"=now()-interval '1 second' WHERE "key"=${key}`;
  assert.equal(await post(a), 204);
  console.log("PASS separate actions and expired window reset");
  const down = await start(true);
  assert.equal(await post(down), 503);
  assert.equal(await post(down, "logout"), 204);
  console.log("PASS simulated outage and logout exclusion");
} finally {
  for (const s of servers) s.close();
  try {
    for (const key of keys)
      await prisma.$executeRaw`DELETE FROM public.auth_rate_buckets WHERE "key"=${key}`;
    console.log("Synthetic counters removed");
  } finally {
    await prisma.$disconnect();
  }
}
