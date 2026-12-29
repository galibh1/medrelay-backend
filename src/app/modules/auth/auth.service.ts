import { auditAuth } from "./authAudit.js";
import { Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../errors/AppError.js";
import { env } from "../../config/env.js";
import { hashPassword } from "../../utils/password.js";
import { sendVerificationEmail } from "../email/verification.email.js";
import { createAuthToken, consumeAuthToken } from "./authToken.service.js";
import type { RegisterInput } from "./auth.validation.js";

async function register(payload: RegisterInput) {
  const passwordHash = await hashPassword(payload.password);

  try {
    const result = await prisma.$transaction(
      async (tx) => {
        const user = await tx.user.create({
          data: {
            name: payload.name,
            email: payload.email,
            passwordHash,
            phone: payload.phone ?? null,
            role: "PATIENT",
            isEmailVerified: false,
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

        await auditAuth(tx, "PATIENT_REGISTERED", user.id);
        const verification = await createAuthToken(tx, {
          userId: user.id,
          email: user.email,
          purpose: "VERIFY_EMAIL",
        });

        return {
          user,
          token: verification.token,
        };
      },
      {
        maxWait: 10000,
        timeout: 15000,
      },
    );

    const isLocalTestAddress = env.NODE_ENV !== "production" && result.user.email.endsWith(".test");

    if (!isLocalTestAddress) {
      try {
        await sendVerificationEmail(result.user.email, result.token);
      } catch {
        console.error("Registration verification email delivery failed", {
          environment: env.NODE_ENV,
        });
      }
    }

    return result.user;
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

async function verifyEmail(token: string) {
  await prisma.$transaction(
    async (tx) => {
      const identity = await consumeAuthToken(tx, token, "VERIFY_EMAIL");

      const updated = await tx.user.updateMany({
        where: {
          id: identity.userId,
          email: identity.email,
          status: "ACTIVE",
          deletedAt: null,
          isEmailVerified: false,
        },
        data: {
          isEmailVerified: true,
        },
      });

      if (updated.count !== 1) {
        throw new AppError(400, "Invalid or expired token");
      }
      await auditAuth(tx, "EMAIL_VERIFIED", identity.userId);
    },
    {
      maxWait: 10000,
      timeout: 15000,
    },
  );
}

export const AuthService = {
  register,
  verifyEmail,
};
