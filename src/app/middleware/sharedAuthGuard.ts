import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { Router } from "express";
import type { RequestHandler } from "express";
import { ipKeyGenerator } from "express-rate-limit";
import { env } from "../config/env.js";
import { prisma } from "../lib/prisma.js";

export function bucketKey(action: string, ip: string) {
  if (!isIP(ip)) throw new Error("Missing client address");
  return createHmac("sha256", Buffer.from(env.JWT_ACCESS_SECRET, "hex"))
    .update("medrelay:rate:v1:" + action + ":" + ipKeyGenerator(ip, 56))
    .digest("hex");
}

// One statement per attempt. PostgreSQL serializes updates to the same key.
// Retire a bounded number of other expired keys when opening a window.
export async function takeSlot(key: string, limit: number) {
  const [row] = await prisma.$queryRaw<{ hits: number; retry: number }[]>`
    WITH slot AS (
      INSERT INTO public.auth_rate_buckets AS b ("key",hits,"expiresAt")
      VALUES (${key},1,statement_timestamp()+interval '15 minutes')
      ON CONFLICT ("key") DO UPDATE SET
        hits = CASE WHEN b."expiresAt" <= statement_timestamp() THEN 1
                    ELSE LEAST(b.hits+1,${limit + 1}::int) END,
        "expiresAt" = CASE WHEN b."expiresAt" <= statement_timestamp()
                       THEN statement_timestamp()+interval '15 minutes'
                       ELSE b."expiresAt" END
      RETURNING hits,"expiresAt"
    ), stale AS (
      SELECT "key" FROM public.auth_rate_buckets
      WHERE (SELECT hits FROM slot) = 1 AND "key" <> ${key}
        AND "expiresAt" <= statement_timestamp()
      ORDER BY "expiresAt" LIMIT 8 FOR UPDATE SKIP LOCKED
    ), removed AS (
      DELETE FROM public.auth_rate_buckets WHERE "key" IN (SELECT "key" FROM stale)
    )
    SELECT hits, GREATEST(1,ceil(extract(epoch FROM ("expiresAt"-clock_timestamp()))))::int AS retry FROM slot
  `;
  if (!row) throw new Error("Missing rate limit result");
  return { allowed: row.hits <= limit, retry: row.retry };
}

export function createSharedAuthGuard(consume: typeof takeSlot = takeSlot) {
  const router = Router();
  function budget(action: string, limit: number): RequestHandler {
    return async (req, res, next) => {
      try {
        const slot = await consume(bucketKey(action, req.ip ?? ""), limit);
        if (!slot.allowed) {
          res
            .set("Retry-After", String(slot.retry))
            .status(429)
            .json({
              success: false,
              message: "Too many requests. Please try again later.",
              errors: [{ path: "request", message: "Request rate limit exceeded" }],
            });
          return;
        }
      } catch {
        console.error("Shared authentication limiter unavailable", { action });
        res
          .set("Retry-After", "30")
          .status(503)
          .json({
            success: false,
            message: "Service temporarily unavailable",
            errors: [{ path: "request", message: "Please try again later" }],
          });
        return;
      }
      next();
    };
  }
  router.post("/auth/register", budget("register", 10));
  router.post("/auth/login", budget("login", 60));
  router.post("/auth/verify-email", budget("verify", 60));
  router.post("/auth/refresh-token", budget("refresh", 120));
  router.patch("/users/change-password", budget("change", 30));
  router.post("/auth/resend-verification", budget("resend", 10));
  router.post("/auth/forgot-password", budget("forgot", 10));
  router.post("/auth/reset-password", budget("reset", 20));
  return router;
}
export const sharedAuthGuard = createSharedAuthGuard();
