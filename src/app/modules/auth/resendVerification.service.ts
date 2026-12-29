import { auditAuth } from "./authAudit.js";
import { env } from "../../config/env.js";
import { prisma } from "../../lib/prisma.js";
import { sendVerificationEmail } from "../email/verification.email.js";
import { createAuthToken } from "./authToken.service.js";

const RESEND_COOLDOWN_MS = 60_000;

export async function resendVerification(email: string) {
  const candidate = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });

  if (!candidate) return;

  const result = await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`
        SELECT id
        FROM users
        WHERE id = ${candidate.id}::uuid
        FOR UPDATE
      `;

      const user = await tx.user.findFirst({
        where: {
          id: candidate.id,
          email,
          status: "ACTIVE",
          deletedAt: null,
          isEmailVerified: false,
          passwordHash: { not: null },
        },
        select: {
          id: true,
          email: true,
        },
      });

      if (!user) return null;

      const existing = await tx.authToken.findUnique({
        where: {
          userId_purpose: {
            userId: user.id,
            purpose: "VERIFY_EMAIL",
          },
        },
        select: {
          createdAt: true,
        },
      });

      if (existing && Date.now() - existing.createdAt.getTime() < RESEND_COOLDOWN_MS) {
        return null;
      }

      const verification = await createAuthToken(tx, {
        userId: user.id,
        email: user.email,
        purpose: "VERIFY_EMAIL",
      });

      await auditAuth(tx, "VERIFICATION_EMAIL_REISSUED", user.id);
      return {
        email: user.email,
        token: verification.token,
      };
    },
    {
      maxWait: 10000,
      timeout: 15000,
    },
  );

  if (!result) return;

  const isLocalTestAddress = env.NODE_ENV !== "production" && result.email.endsWith(".test");

  if (isLocalTestAddress) return;

  try {
    await sendVerificationEmail(result.email, result.token);
  } catch {
    console.error("Verification resend delivery failed", {
      environment: env.NODE_ENV,
    });
  }
}
