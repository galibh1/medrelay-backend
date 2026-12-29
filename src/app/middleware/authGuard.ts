import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { onVercel } from "./rateLimiter.js";

// Mount before body parsing so parser errors and 429s are private too.
export function createAuthGuard() {
  const guard = Router();
  guard.use(["/auth", "/users"], (_req, res, next) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    next();
  });
  // Separate per-process counters avoid sharing one budget across unrelated actions.
  function budget(identifier: string, limit: number, skipSuccessfulRequests = false) {
    return rateLimit({
      identifier,
      windowMs: 15 * 60 * 1000,
      limit,
      skipSuccessfulRequests,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      validate: { forwardedHeader: !onVercel },
      handler: (_req, res) => {
        res.status(429).json({
          success: false,
          message: "Too many requests. Please try again later.",
          errors: [{ path: "request", message: "Request rate limit exceeded" }],
        });
      },
    });
  }
  guard.post("/auth/register", budget("registration", 10));
  guard.post("/auth/login", budget("login", 20, true));
  guard.post("/auth/verify-email", budget("verify-email", 30, true));
  guard.post("/auth/refresh-token", budget("refresh", 30, true));
  guard.patch("/users/change-password", budget("change-password", 10, true));
  return guard;
}
export const authGuard = createAuthGuard();
