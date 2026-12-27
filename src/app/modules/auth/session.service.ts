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
const active = { status: "ACTIVE", deletedAt: null } as const;

type Tx = Prisma.TransactionClient;
type Identity = { userId: string; sid: string };

// Serialize session mutations per user, including password changes.
async function lockUser(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${id}::uuid FOR UPDATE`;
}

async function issue(tx: Tx, userId: string, familyId: string, expiresAt: Date) {
  const refreshToken = randomBytes(32).toString("base64url");
  const session = await tx.refreshSession.create({
    data: { userId, familyId, expiresAt, tokenHash: digest(refreshToken) },
  });
  const now = Math.floor(Date.now() / 1000);
  const exp = Math.min(now + lifetime, Math.floor(expiresAt.getTime() / 1000));
  if (exp <= now) throw denied();
  const accessToken = await new SignJWT({ sid: session.id })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(userId)
    .setIssuedAt(now)
    .setExpirationTime(exp)
    .sign(key);
  return { accessToken, refreshToken, tokenType: "Bearer", expiresIn: exp - now };
}

export async function login(email: string, password: string) {
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, passwordHash: true },
  });
  const ok = await verifyPassword(password, user?.passwordHash ?? (await dummyHash));
  const invalid = () => new AppError(401, "Invalid email or password");
  if (!user?.passwordHash || !ok) throw invalid();
  return prisma.$transaction(async (tx) => {
    await lockUser(tx, user.id);
    const current = await tx.user.findFirst({
      where: { id: user.id, passwordHash: user.passwordHash, ...active },
      select: publicFields,
    });
    if (!current) throw invalid();
    const tokens = await issue(tx, user.id, randomUUID(), new Date(Date.now() + 604800000));
    return { user: current, ...tokens };
  });
}

async function revoke(tx: Tx, familyId: string) {
  await tx.refreshSession.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function rotate(token: string) {
  const tokenHash = digest(token);
  const candidate = await prisma.refreshSession.findUnique({
    where: { tokenHash },
    select: { userId: true },
  });
  if (!candidate) throw denied();
  const result = await prisma.$transaction(async (tx) => {
    await lockUser(tx, candidate.userId);
    const row = await tx.refreshSession.findUnique({ where: { tokenHash } });
    if (!row) return null;
    if (row.revokedAt || row.expiresAt.getTime() <= Date.now()) {
      await revoke(tx, row.familyId);
      return null;
    }
    const user = await tx.user.findFirst({
      where: { id: row.userId, ...active },
      select: { id: true },
    });
    if (!user) {
      await revoke(tx, row.familyId);
      return null;
    }
    await tx.refreshSession.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
    return issue(tx, row.userId, row.familyId, row.expiresAt);
  });
  // Throw after commit so replay detection actually revokes the whole family.
  if (!result) throw denied();
  return result;
}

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
    identity = { userId: z.uuid().parse(payload.sub), sid: z.uuid().parse(payload.sid) };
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
    select: { user: { select: publicFields } },
  });
  if (!session) throw denied();
  return { ...identity, user: session.user };
}

export async function logout({ userId, sid }: Identity) {
  await prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);
    const row = await tx.refreshSession.findFirst({ where: { id: sid, userId } });
    if (row) await revoke(tx, row.familyId);
  });
}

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
  if (await verifyPassword(newPassword, user.passwordHash))
    throw new AppError(400, "Choose a different password");
  const passwordHash = await hashPassword(newPassword);
  await prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);
    const updated = await tx.user.updateMany({
      where: {
        id: userId,
        ...active,
        passwordHash: user.passwordHash,
        sessions: { some: { id: sid, revokedAt: null, expiresAt: { gt: new Date() } } },
      },
      data: { passwordHash },
    });
    if (updated.count !== 1) throw denied();
    await tx.refreshSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  });
}
