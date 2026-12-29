import type { Request, Response } from "express";
import { z } from "zod";
import { registerSchema } from "./auth.validation.js";
import { AuthService } from "./auth.service.js";

const verifyEmailSchema = z.strictObject({
  token: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{43}$/, "Invalid verification token"),
});

async function register(req: Request, res: Response): Promise<void> {
  const payload = registerSchema.parse(req.body);

  const user = await AuthService.register(payload);

  res.set("Cache-Control", "no-store");

  res.status(201).json({
    success: true,
    message: "Patient registered successfully",
    data: user,
  });
}

async function verifyEmail(req: Request, res: Response): Promise<void> {
  res.set("Cache-Control", "no-store");

  const { token } = verifyEmailSchema.parse(req.body);

  await AuthService.verifyEmail(token);

  res.status(200).json({
    success: true,
    message: "Email verified successfully",
  });
}

export const AuthController = {
  register,
  verifyEmail,
};
