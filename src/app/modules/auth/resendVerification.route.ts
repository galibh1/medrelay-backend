import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { onVercel } from "../../middleware/rateLimiter.js";
import { resendVerification } from "./resendVerification.service.js";

export const resendVerificationRoutes = Router();

const resendSchema = z.strictObject({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email("Invalid email address")),
});

const resendLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  validate: {
    forwardedHeader: !onVercel,
  },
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

resendVerificationRoutes.post("/resend-verification", resendLimiter, async (req, res) => {
  res.set("Cache-Control", "no-store");

  const { email } = resendSchema.parse(req.body);

  await resendVerification(email);

  res.status(200).json({
    success: true,
    message: "If your account is eligible, a verification email will be sent.",
  });
});
