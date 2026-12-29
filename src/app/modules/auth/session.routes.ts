import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../errors/AppError.js";
import { Router } from "express";
import type { RequestHandler } from "express";
import { z } from "zod";
import { registerSchema } from "./auth.validation.js";
import { authenticate, changePassword, login, logout, rotate } from "./session.service.js";

const loginSchema = registerSchema.pick({ email: true, password: true });
const refreshSchema = z.strictObject({ refreshToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
const passwordSchema = z.strictObject({
  currentPassword: registerSchema.shape.password,
  newPassword: registerSchema.shape.password,
});

const privateResponse: RequestHandler = (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
};

type AuthLocals = { identity: Awaited<ReturnType<typeof authenticate>> };
export type ProtectedHandler = RequestHandler<
  Record<string, string>,
  unknown,
  unknown,
  Record<string, string>,
  AuthLocals
>;

export const requireAuth: ProtectedHandler = async (req, res, next) => {
  res.locals.identity = await authenticate(req.get("authorization"));
  next();
};

export const sessionRoutes: Router = Router();
export const userRoutes: Router = Router();

sessionRoutes.use(privateResponse);
userRoutes.use(privateResponse);

sessionRoutes.post("/login", async (req, res) => {
  const { email, password } = loginSchema.parse(req.body);
  const data = await login(email, password);
  res.json({ success: true, message: "Login successful", data });
});

sessionRoutes.post("/refresh-token", async (req, res) => {
  const { refreshToken } = refreshSchema.parse(req.body);
  const data = await rotate(refreshToken);
  res.json({ success: true, message: "Session refreshed", data });
});

const endSession: ProtectedHandler = async (_req, res) => {
  await logout(res.locals.identity);
  res.json({ success: true, message: "Logged out", data: null });
};
const profile: ProtectedHandler = (_req, res) => {
  res.json({ success: true, message: "Profile retrieved", data: res.locals.identity.user });
};
const updatePassword: ProtectedHandler = async (req, res) => {
  const { currentPassword, newPassword } = passwordSchema.parse(req.body);
  await changePassword(res.locals.identity, currentPassword, newPassword);
  res.json({ success: true, message: "Password changed. Sign in again.", data: null });
};

sessionRoutes.post("/logout", requireAuth, endSession);
userRoutes.get("/me", requireAuth, profile);
userRoutes.patch("/change-password", requireAuth, updatePassword);

const edits = registerSchema
  .pick({ name: true, phone: true })
  .partial()
  .refine((v) => v.name !== undefined || v.phone !== undefined, "Provide name or phone");
const editProfile: ProtectedHandler = async (req, res) => {
  const input = edits.parse(req.body);
  const { userId, sid } = res.locals.identity;
  const data = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
    const rows = await tx.user.updateManyAndReturn({
      where: {
        id: userId,
        status: "ACTIVE",
        deletedAt: null,
        sessions: { some: { id: sid, revokedAt: null, expiresAt: { gt: new Date() } } },
      },
      data: input,
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        role: true,
        isEmailVerified: true,
        createdAt: true,
      },
    });
    if (!rows[0]) throw new AppError(401, "Invalid or expired session");
    await tx.auditLog.create({
      data: { actorId: userId, action: "PROFILE_UPDATED", entityType: "User", entityId: userId },
    });
    return rows[0];
  });
  res.json({ success: true, message: "Profile updated", data });
};
userRoutes.patch("/me", requireAuth, editProfile);
