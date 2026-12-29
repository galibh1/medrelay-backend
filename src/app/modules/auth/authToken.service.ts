import { createHash, randomBytes } from "node:crypto";
import type { AuthTokenPurpose, Prisma } from "../../../generated/prisma/client.js";
import { AppError } from "../../errors/AppError.js";

type Tx = Prisma.TransactionClient;

const TOKEN_LIFETIME = {
  VERIFY_EMAIL: 24 * 60 * 60 * 1000,
  RESET_PASSWORD: 15 * 60 * 1000,
} satisfies Record<AuthTokenPurpose, number>;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function invalidToken() {
  return new AppError(400, "Invalid or expired token");
}

type CreateTokenInput = {
  userId: string;
  email: string;
  purpose: AuthTokenPurpose;
};

export async function createAuthToken(tx: Tx, input: CreateTokenInput) {
  const { userId, email, purpose } = input;

  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashToken(token);

  const now = new Date();

  const expiresAt = new Date(now.getTime() + TOKEN_LIFETIME[purpose]);

  await tx.authToken.upsert({
    where: {
      userId_purpose: {
        userId,
        purpose,
      },
    },
    create: {
      userId,
      email,
      purpose,
      tokenHash,
      expiresAt,
    },
    update: {
      email,
      tokenHash,
      expiresAt,
      usedAt: null,
      createdAt: now,
    },
  });

  return {
    token,
    expiresAt,
  };
}

export async function consumeAuthToken(tx: Tx, token: string, purpose: AuthTokenPurpose) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw invalidToken();
  }

  const tokenHash = hashToken(token);

  const record = await tx.authToken.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      userId: true,
      email: true,
      purpose: true,
      expiresAt: true,
      usedAt: true,
    },
  });

  if (
    !record ||
    record.purpose !== purpose ||
    record.usedAt !== null ||
    record.expiresAt.getTime() <= Date.now()
  ) {
    throw invalidToken();
  }

  await tx.$queryRaw`
    SELECT id
    FROM users
    WHERE id = ${record.userId}::uuid
    FOR UPDATE
  `;

  const user = await tx.user.findFirst({
    where: {
      id: record.userId,
      email: record.email,
      status: "ACTIVE",
      deletedAt: null,
    },
    select: {
      id: true,
      email: true,
      isEmailVerified: true,
      passwordHash: true,
    },
  });

  if (!user || !user.passwordHash) {
    throw invalidToken();
  }

  if (purpose === "VERIFY_EMAIL" && user.isEmailVerified) {
    throw invalidToken();
  }

  const now = new Date();

  const consumed = await tx.authToken.updateMany({
    where: {
      id: record.id,
      tokenHash,
      userId: record.userId,
      email: record.email,
      purpose,
      usedAt: null,
      expiresAt: {
        gt: now,
      },
    },
    data: {
      usedAt: now,
    },
  });

  if (consumed.count !== 1) {
    throw invalidToken();
  }

  return {
    userId: user.id,
    email: user.email,
  };
}

export async function invalidateAuthTokens(tx: Tx, userId: string, purpose?: AuthTokenPurpose) {
  await tx.authToken.updateMany({
    where: {
      userId,
      ...(purpose ? { purpose } : {}),
      usedAt: null,
    },
    data: {
      usedAt: new Date(),
    },
  });
}
