import { z } from "zod";
import { UserStatus } from "../../../generated/prisma/client.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";

const input = z.strictObject({ status: z.enum(UserStatus) });
export async function changeStatus(actorId: string, sid: string, id: unknown, body: unknown) {
  const targetId = z.uuid().parse(id).toLowerCase();
  const { status } = input.parse(body);
  if (targetId === actorId) throw new AppError(403, "You cannot change your own status");
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id IN (${actorId}::uuid,${targetId}::uuid) ORDER BY id FOR UPDATE`;
      const actor = await tx.user.findFirst({
        where: {
          id: actorId,
          role: "ADMIN",
          deletedAt: null,
          status: "ACTIVE",
          sessions: { some: { id: sid, revokedAt: null, expiresAt: { gt: new Date() } } },
        },
        select: { id: true },
      });
      if (!actor) throw new AppError(403, "Admin access required");
      const target = await tx.user.findFirst({
        where: { id: targetId, deletedAt: null },
        select: { id: true, role: true, status: true, updatedAt: true },
      });
      if (!target) throw new AppError(404, "User not found");
      if (target.role === "ADMIN") throw new AppError(403, "Administrator accounts are protected");
      if (target.status === status) return target;
      if (status !== "ACTIVE") {
        if (target.role === "DRIVER") {
          const busy = await tx.dispatch.findFirst({
            where: { driverId: targetId, status: { in: ["ASSIGNED", "ACCEPTED"] } },
            select: { id: true },
          });
          if (busy)
            throw new AppError(409, "Resolve the active dispatch before disabling this driver");
          await tx.driverProfile.updateMany({
            where: { userId: targetId },
            data: { status: "OFFLINE", latitude: null, longitude: null, locatedAt: null },
          });
        }
        await tx.refreshSession.updateMany({
          where: { userId: targetId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      const updated = await tx.user.update({
        where: { id: targetId },
        data: { status },
        select: { id: true, role: true, status: true, updatedAt: true },
      });
      await tx.auditLog.create({
        data: {
          actorId,
          entityId: targetId,
          entityType: "User",
          action: "USER_STATUS_CHANGED",
          metadata: { from: target.status, to: status },
        },
      });
      return updated;
    },
    { timeout: 15000 },
  );
}
