import { auditAuth } from "./authAudit.js";
import { createHash } from "node:crypto";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { env } from "../../config/env.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import { onVercel } from "../../middleware/rateLimiter.js";
import { hashPassword, verifyPassword } from "../../utils/password.js";
import { sendEmail } from "../email/email.service.js";
import { registerSchema } from "./auth.validation.js";
import { createAuthToken, consumeAuthToken } from "./authToken.service.js";

export const recoveryRoutes = Router();
const options = { maxWait: 10000, timeout: 15000 };
const purpose = "RESET_PASSWORD";
const eligible = {
  status: "ACTIVE",
  deletedAt: null,
  isEmailVerified: true,
  passwordHash: { not: null },
} as const;
const invalid = () => new AppError(400, "Invalid or expired token");
const forgot = registerSchema.pick({ email: true });
const reset = z.strictObject({
  token: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{43}$/, "Invalid reset code"),
  newPassword: registerSchema.shape.password,
});

function limit(max: number) {
  return rateLimit({
    windowMs: 900000,
    limit: max,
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

async function notify(email: string, code?: string) {
  if (env.NODE_ENV !== "production" && email.endsWith(".test")) return;
  const title = code ? "Reset your password" : "Your password was changed";
  const detail = code
    ? "Enter this code in MedRelay within 15 minutes. Never share it. If you did not request this, ignore this email."
    : "All MedRelay sessions have been signed out. If you did not change your password, secure your email and request a new password reset immediately.";
  try {
    await sendEmail({
      to: email,
      subject: "MedRelay | " + title,
      text: ["MedRelay", title, detail, code].filter(Boolean).join("\n\n"),
      html: `<div style="max-width:540px;margin:auto;font:16px/1.6 Arial;color:#0f172a"><div style="background:#0f172a;color:white;padding:24px;font-size:24px"><b style="color:#f87171">+</b> MedRelay</div><div style="padding:24px"><h2>${title}</h2><p>${detail}</p>${code ? `<p style="background:#f1f5f9;padding:16px;font-family:monospace;word-break:break-all">${code}</p>` : ""}</div></div>`,
    });
  } catch {
    console.error(code ? "Recovery email delivery failed" : "Password change notification failed");
  }
}

recoveryRoutes.post("/forgot-password", limit(10), async (req, res) => {
  res.set("Cache-Control", "no-store");
  const { email } = forgot.parse(req.body);
  const issued = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM users WHERE email = ${email} FOR UPDATE`;
    const user = await tx.user.findFirst({ where: { email, ...eligible }, select: { id: true } });
    if (!user) return null;
    const previous = await tx.authToken.findUnique({
      where: { userId_purpose: { userId: user.id, purpose } },
      select: { createdAt: true },
    });
    if (previous && Date.now() - previous.createdAt.getTime() < 60000) return null;
    await auditAuth(tx, "PASSWORD_RESET_REQUESTED", user.id);
    return createAuthToken(tx, { userId: user.id, email, purpose });
  }, options);
  if (issued) await notify(email, issued.token);
  res.json({
    success: true,
    message: "If your account is eligible, a password reset code will be sent.",
  });
});

recoveryRoutes.post("/reset-password", limit(20), async (req, res) => {
  res.set("Cache-Control", "no-store");
  const { token, newPassword } = reset.parse(req.body);
  // Avoid expensive bcrypt work for unknown tokens. Recheck under lock before committing.
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const row = await prisma.authToken.findFirst({
    where: { tokenHash, purpose, usedAt: null, expiresAt: { gt: new Date() }, user: eligible },
    select: { email: true, user: { select: { email: true, passwordHash: true } } },
  });
  const oldHash = row?.user.passwordHash;
  if (!row || !oldHash || row.email !== row.user.email) throw invalid();
  if (await verifyPassword(newPassword, oldHash))
    throw new AppError(400, "Choose a different password");
  const passwordHash = await hashPassword(newPassword);
  const email = await prisma.$transaction(async (tx) => {
    const identity = await consumeAuthToken(tx, token, purpose);
    const updated = await tx.user.updateMany({
      where: { ...eligible, id: identity.userId, email: identity.email, passwordHash: oldHash },
      data: { passwordHash },
    });
    if (updated.count !== 1) throw invalid();
    await tx.refreshSession.updateMany({
      where: { userId: identity.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await auditAuth(tx, "PASSWORD_RESET_COMPLETED", identity.userId);
    return identity.email;
  }, options);
  await notify(email);
  res.json({ success: true, message: "Password reset successfully. Sign in again." });
});
