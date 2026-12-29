import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";

const page = z.strictObject({
  meta: z.strictObject({
    page: z.literal(1),
    limit: z.literal(10),
    total: z.int().nonnegative(),
    totalPages: z.int().nonnegative(),
  }),
  data: z
    .array(
      z.strictObject({
        id: z.uuid(),
        name: z.string(),
        address: z.string(),
        latitude: z.number(),
        longitude: z.number(),
        isActive: z.literal(true),
        deletedAt: z.null(),
        createdAt: z.coerce.date(),
        updatedAt: z.coerce.date(),
      }),
    )
    .max(10),
});
type Directory = {
  meta: { page: number; limit: number; total: number; totalPages: number };
  data: unknown[];
};
function settings() {
  const {
    UPSTASH_REDIS_REST_URL: url,
    UPSTASH_REDIS_REST_TOKEN: token,
    DATABASE_URL: db,
  } = process.env;
  if (!url || !token || !db || !/^https:\/\/[a-z0-9-]+\.upstash\.io\/?$/i.test(url)) return;
  const namespace = createHash("sha256")
    .update(new URL(db).host + new URL(db).pathname)
    .digest("hex")
    .slice(0, 24);
  const key = "medrelay:" + namespace + ":active-hospitals:v1";
  const seconds = Number(process.env.HOSPITAL_CACHE_TTL_SECONDS ?? 60);
  const ttl = Number.isInteger(seconds) && seconds >= 1 && seconds <= 300 ? seconds : 60;
  async function command(...args: (string | number)[]) {
    const reply = await fetch(url!, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(process.env.NODE_ENV === "development" ? 2500 : 650),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
    if (!reply.ok) throw new Error("Cache unavailable");
    const result = (await reply.json()) as { result?: unknown; error?: unknown };
    if (result.error || result.result === undefined) throw new Error("Cache unavailable");
    return result.result;
  }
  return { key, ttl, command };
}
export async function invalidateDirectory() {
  try {
    const c = settings();
    if (c) await c.command("DEL", c.key);
  } catch {
    console.warn("Hospital cache invalidation failed");
  }
}
export async function cachedDirectory(read: () => Promise<Directory>) {
  const c = settings();
  const bypass = async () => ({ result: await read(), status: "BYPASS" });
  if (!c) return bypass();
  const marker = "loading:" + randomUUID();
  try {
    const hit = await c.command("GET", c.key);
    if (typeof hit === "string") {
      if (hit.startsWith("loading:")) return bypass();
      return { result: page.parse(JSON.parse(hit)), status: "HIT" };
    }
    if ((await c.command("SET", c.key, marker, "EX", 30, "NX")) !== "OK") return bypass();
  } catch {
    return bypass();
  }
  const result = await read();
  // Publish only if no invalidation occurred during the database read.
  try {
    const script =
      "if redis.call('GET',KEYS[1])==ARGV[1] then redis.call('SET',KEYS[1],ARGV[2],'EX',ARGV[3]); return 1 end; return 0";
    const saved = await c.command(
      "EVAL",
      script,
      1,
      c.key,
      marker,
      JSON.stringify(page.parse(result)),
      c.ttl,
    );
    return { result, status: saved === 1 ? "MISS" : "BYPASS" };
  } catch {
    return { result, status: "BYPASS" };
  }
}
