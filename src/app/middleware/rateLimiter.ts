import { rateLimit } from "express-rate-limit";
import { env } from "../config/env.js";

export const onVercel = env.NODE_ENV === "production" && process.env.VERCEL === "1";

export const globalRateLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  limit: env.RATE_LIMIT_MAX,
  standardHeaders: "draft-8",
  legacyHeaders: false,

  // Express uses X-Forwarded-For and ignores the separate Forwarded header.
  validate: { forwardedHeader: !onVercel },

  handler: (_req, res) => {
    res.status(429).json({
      success: false,
      message: "Too many requests. Please try again later.",
      errors: [
        {
          path: "request",
          message: "Request rate limit exceeded",
        },
      ],
    });
  },
});
