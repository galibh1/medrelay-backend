import { Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../errors/AppError.js";
import { hashPassword } from "../../utils/password.js";
import type { RegisterInput } from "./auth.validation.js";

async function register(payload: RegisterInput) {
  const passwordHash = await hashPassword(payload.password);

  try {
    return await prisma.user.create({
      data: {
        name: payload.name,
        email: payload.email,
        passwordHash,
        phone: payload.phone ?? null,
        role: "PATIENT",
      },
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
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new AppError(409, "Email already registered", [
        {
          path: "email",
          message: "An account with this email already exists",
        },
      ]);
    }

    throw error;
  }
}

export const AuthService = {
  register,
};
