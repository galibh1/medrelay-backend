import assert from "node:assert/strict";
import {
  cachedDirectory,
  invalidateDirectory,
} from "../dist/app/modules/hospital/directoryCache.js";
const original = globalThis.fetch;
let stored = null;
let reads = 0;
const read = async () => {
  reads++;
  return { meta: { page: 1, limit: 10, total: 0, totalPages: 0 }, data: [] };
};
delete process.env.UPSTASH_REDIS_REST_TOKEN;
assert.equal((await cachedDirectory(read)).status, "BYPASS");
Object.assign(process.env, {
  DATABASE_URL: "postgres://localhost/test",
  UPSTASH_REDIS_REST_URL: "https://fixture.upstash.io",
  UPSTASH_REDIS_REST_TOKEN: "fixture",
});
globalThis.fetch = async (_, opts) => {
  const [cmd, , arg, , marker, json] = JSON.parse(opts.body);
  let result = null;
  if (cmd === "GET") result = stored;
  if (cmd === "SET" && stored === null) {
    stored = arg;
    result = "OK";
  }
  if (cmd === "DEL") {
    stored = null;
    result = 1;
  }
  if (cmd === "EVAL" && stored === marker) {
    stored = json;
    result = 1;
  }
  return Response.json({ result });
};
try {
  assert.equal((await cachedDirectory(read)).status, "MISS");
  assert.equal((await cachedDirectory(read)).status, "HIT");
  assert.equal(reads, 2);
  await invalidateDirectory();
  assert.equal((await cachedDirectory(read)).status, "MISS");
  await invalidateDirectory();
  assert.equal(
    (
      await cachedDirectory(async () => {
        await invalidateDirectory();
        return read();
      })
    ).status,
    "BYPASS",
  );
  assert.equal(stored, null);
  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  assert.equal((await cachedDirectory(read)).status, "BYPASS");
  await assert.rejects(
    cachedDirectory(async () => {
      throw new Error("database failed");
    }),
    /database failed/,
  );
  console.log("Directory cache simulation passed");
} finally {
  globalThis.fetch = original;
}
