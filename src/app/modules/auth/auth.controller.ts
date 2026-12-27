import type { Request, Response } from "express";
import { registerSchema } from "./auth.validation.js";
import { AuthService } from "./auth.service.js";

async function register(req: Request, res: Response): Promise<void> {
  const payload = registerSchema.parse(req.body);

  const user = await AuthService.register(payload);

  res.status(201).json({
    success: true,
    message: "Patient registered successfully",
    data: user,
  });
}

export const AuthController = {
  register,
};
