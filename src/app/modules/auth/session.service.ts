import { auditAuth } from "./authAudit.js";
import { invalidateAuthTokens } from "./authToken.service.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { z } from "zod";
import type { Prisma } from "../../../generated/prisma/client.js";
import { env } from "../../config/env.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import { hashPassword, verifyPassword } from "../../utils/password.js";

const key = Buffer.from(env.JWT_ACCESS_SECRET, "hex");
const issuer = "medrelay-api";
const audience = "medrelay-client";
const lifetime = 900;
const dummyHash = hashPassword(randomBytes(32).toString("hex"));

const digest = (token: string) => createHash("sha256").update(token).digest("hex");

const denied = () => new AppError(401, "Invalid or expired session");

const publicFields = {
  id: true,
  name: true,
  email: true,
  role: true,
  phone: true,
  isEmailVerified: true,
  createdAt: true,
} as const;

const active = {
  status: "ACTIVE",
  deletedAt: null,
} as const;

type Tx = Prisma.TransactionClient;
type Identity = { userId: string; sid: string };

// Serialize session mutations per user, including password changes.
async function lockUser(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${id}::uuid FOR UPDATE`;
}

// Issue access and refresh tokens.
async function issue(tx: Tx, userId: string, familyId: string, expiresAt: Date) {
  const refreshToken = randomBytes(32).toString("base64url");

  const session = await tx.refreshSession.create({
    data: {
      userId,
      familyId,
      expiresAt,
      tokenHash: digest(refreshToken),
    },
  });

  const now = Math.floor(Date.now() / 1000);

  const exp = Math.min(now + lifetime, Math.floor(expiresAt.getTime() / 1000));

  if (exp <= now) throw denied();

  const accessToken = await new SignJWT({
    sid: session.id,
  })
    .setProtectedHeader({
      alg: "HS256",
      typ: "JWT",
    })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(userId)
    .setIssuedAt(now)
    .setExpirationTime(exp)
    .sign(key);

  return {
    accessToken,
    refreshToken,
    tokenType: "Bearer",
    expiresIn: exp - now,
  };
}

// Email and password authentication.
export async function login(email: string, password: string) {
  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      passwordHash: true,
    },
  });

  const ok = await verifyPassword(password, user?.passwordHash ?? (await dummyHash));

  const invalid = () => new AppError(401, "Invalid email or password");

  if (!user?.passwordHash || !ok) throw invalid();

  return prisma.$transaction(async (tx) => {
    await lockUser(tx, user.id);

    const current = await tx.user.findFirst({
      where: {
        id: user.id,
        passwordHash: user.passwordHash,
        ...active,
      },
      select: publicFields,
    });

    if (!current) throw invalid();

    const tokens = await issue(tx, user.id, randomUUID(), new Date(Date.now() + 604800000));

    await auditAuth(tx, "LOGIN_SUCCESS", user.id);
    return {
      user: current,
      ...tokens,
    };
  });
}

// Revoke all refresh sessions belonging to a token family.
async function revoke(tx: Tx, familyId: string) {
  return tx.refreshSession.updateMany({
    where: {
      familyId,
      revokedAt: null,
    },
    data: {
      revokedAt: new Date(),
    },
  });
}

// Rotate refresh tokens and detect token replay.
export async function rotate(token: string) {
  const tokenHash = digest(token);

  const candidate = await prisma.refreshSession.findUnique({
    where: { tokenHash },
    select: { userId: true },
  });

  if (!candidate) throw denied();

  const result = await prisma.$transaction(async (tx) => {
    await lockUser(tx, candidate.userId);

    const row = await tx.refreshSession.findUnique({
      where: { tokenHash },
    });

    if (!row) return null;

    if (row.revokedAt || row.expiresAt.getTime() <= Date.now()) {
      const revoked = await revoke(tx, row.familyId);
      // Only report reuse when a newer, still-live family member was revoked.
      if (row.revokedAt && row.expiresAt.getTime() > Date.now() && revoked.count > 0) {
        await auditAuth(tx, "REFRESH_TOKEN_REUSE_DETECTED", row.userId);
      }
      return null;
    }

    const user = await tx.user.findFirst({
      where: {
        id: row.userId,
        ...active,
      },
      select: { id: true },
    });

    if (!user) {
      await revoke(tx, row.familyId);
      return null;
    }

    await tx.refreshSession.update({
      where: { id: row.id },
      data: { revokedAt: new Date() },
    });

    return issue(tx, row.userId, row.familyId, row.expiresAt);
  });

  // Throw after commit so replay detection revokes the whole family.
  if (!result) throw denied();

  return result;
}

// Verify JWT and check the database session.
export async function authenticate(header: string | undefined) {
  const token = /^Bearer ([^\s]+)$/i.exec(header ?? "")?.[1];

  if (!token) throw denied();

  let identity: Identity;

  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ["HS256"],
      issuer,
      audience,
      typ: "JWT",
      requiredClaims: ["exp", "iat", "sub", "sid"],
    });

    identity = {
      userId: z.uuid().parse(payload.sub),
      sid: z.uuid().parse(payload.sid),
    };
  } catch {
    throw denied();
  }

  const session = await prisma.refreshSession.findFirst({
    where: {
      id: identity.sid,
      userId: identity.userId,
      revokedAt: null,
      expiresAt: { gt: new Date() },
      user: active,
    },
    select: {
      user: {
        select: publicFields,
      },
    },
  });

  if (!session) throw denied();

  return {
    ...identity,
    user: session.user,
  };
}

// Logout and invalidate the current session family.
export async function logout({ userId, sid }: Identity) {
  await prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);

    const row = await tx.refreshSession.findFirst({
      where: {
        id: sid,
        userId,
      },
    });

    if (row) {
      const revoked = await revoke(tx, row.familyId);
      if (revoked.count) await auditAuth(tx, "LOGOUT", userId);
    }
  });
}

// Change password and revoke existing sessions.
export async function changePassword(
  { userId, sid }: Identity,
  currentPassword: string,
  newPassword: string,
) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { passwordHash: true },
  });

  if (!user?.passwordHash || !(await verifyPassword(currentPassword, user.passwordHash))) {
    throw new AppError(401, "Incorrect current password");
  }

  if (await verifyPassword(newPassword, user.passwordHash)) {
    throw new AppError(400, "Choose a different password");
  }

  const passwordHash = await hashPassword(newPassword);

  await prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);

    const updated = await tx.user.updateMany({
      where: {
        id: userId,
        ...active,
        passwordHash: user.passwordHash,
        sessions: {
          some: {
            id: sid,
            revokedAt: null,
            expiresAt: { gt: new Date() },
          },
        },
      },
      data: { passwordHash },
    });

    if (updated.count !== 1) throw denied();
    await auditAuth(tx, "PASSWORD_CHANGED", userId);
    await invalidateAuthTokens(tx, userId, "RESET_PASSWORD");

    await tx.refreshSession.updateMany({
      where: {
        userId,
        revokedAt: null,
      },
      data: {
        revokedAt: new Date(),
      },
    });
  });
}

// Google OAuth authentication.
// A matching email alone never grants access to an existing account.
export async function googleLogin(subject: string, email: string, name: string) {
  const provider = "google";
  const started = Date.now();

  let stage = "lookup";

  try {
    // Perform the initial lookup outside the interactive transaction.
    const link = await prisma.oAuthAccount.findUnique({
      where: {
        provider_subject: {
          provider,
          subject,
        },
      },
      select: {
        userId: true,
      },
    });

    stage = "begin";

    return await prisma.$transaction(
      async (tx) => {
        let user;

        if (link) {
          // Existing Google account.
          stage = "lock";

          await lockUser(tx, link.userId);

          stage = "verify";

          user = await tx.user.findFirst({
            where: {
              id: link.userId,
              email,
              role: "PATIENT",
              ...active,
              oauthAccounts: {
                some: {
                  provider,
                  subject,
                },
              },
            },
            select: publicFields,
          });

          if (!user) throw denied();
        } else {
          // Register a new patient and OAuth identity atomically.
          stage = "register";

          user = await tx.user.create({
            data: {
              name,
              email,
              role: "PATIENT",
              isEmailVerified: true,
              oauthAccounts: {
                create: {
                  provider,
                  subject,
                },
              },
            },
            select: publicFields,
          });
        }

        // Create the authenticated session.
        stage = "session";

        const tokens = await issue(tx, user.id, randomUUID(), new Date(Date.now() + 604800000));

        stage = "audit";
        if (!link) await auditAuth(tx, "PATIENT_REGISTERED", user.id);
        await auditAuth(tx, "GOOGLE_LOGIN_SUCCESS", user.id);
        stage = "commit";

        return {
          user,
          ...tokens,
        };
      },
      {
        maxWait: 10000,
        timeout: 15000,
      },
    );
  } catch (error) {
    if (error instanceof Error && "code" in error) {
      // Prevent duplicate accounts and automatic email-based linking.
      if (error.code === "P2002") {
        throw new AppError(409, "Account conflict. Use the original sign-in method.");
      }

      // Development-only transaction diagnostics.
      if (env.NODE_ENV === "development" && error.code === "P2028") {
        console.error("Google login P2028", {
          stage,
          elapsedMs: Date.now() - started,
        });
      }
    }

    throw error;
  }
}
