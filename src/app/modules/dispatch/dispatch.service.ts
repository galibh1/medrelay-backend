import { z } from "zod";
import { Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../errors/AppError.js";
import { eligibleDrivers } from "../emergency/matching.service.js";

const uuid = z.uuid().transform((s) => s.toLowerCase());
const assignment = z.strictObject({ emergencyId: uuid, driverId: uuid, ambulanceId: uuid });
const reasonInput = z.strictObject({ reason: z.string().trim().min(3).max(300) });
type Tx = Prisma.TransactionClient;
const conflict = () => new AppError(409, "Dispatch or resources are no longer eligible");
const missing = () => new AppError(404, "Dispatch not found");
async function atomic<T>(operation: (tx: Tx) => Promise<T>) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(operation, {
        timeout: 15000,
        isolationLevel: "ReadCommitted",
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError)) throw error;
      if (error.code === "P2002") throw conflict();
      if (error.code !== "P2034") throw error;
      if (attempt >= 2) throw conflict();
      await new Promise((resolve) => setTimeout(resolve, 30 * (attempt + 1) + Math.random() * 40));
    }
  }
}
// Use the same first lock as cancellation. Always re-read state after waiting.
async function lockEmergency(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM emergency_requests WHERE id=${id}::uuid FOR UPDATE`;
  const row = await tx.emergencyRequest.findUnique({
    where: { id },
    select: { status: true, requiredType: true, priority: true },
  });
  if (!row) throw new AppError(404, "Emergency not found");
  return row;
}
async function audit(tx: Tx, actorId: string, entityId: string, action: string) {
  await tx.auditLog.create({ data: { actorId, action, entityId, entityType: "Dispatch" } });
}
async function transition(
  tx: Tx,
  driverId: string,
  ambulanceId: string,
  status: "RESERVED" | "AVAILABLE" | "ON_TRIP",
) {
  const from = status === "RESERVED" ? "AVAILABLE" : "RESERVED";
  const d = await tx.driverProfile.updateMany({
    where: { userId: driverId, ambulanceId, status: from },
    data: { status },
  });
  if (d.count !== 1) throw conflict();
  const a = await tx.ambulance.updateMany({
    where: { id: ambulanceId, deletedAt: null, status: from },
    data: { status },
  });
  if (a.count !== 1) throw conflict();
}
export function assign(adminId: string, body: unknown) {
  const { emergencyId, driverId, ambulanceId } = assignment.parse(body);
  return atomic(async (tx) => {
    const e = await lockEmergency(tx, emergencyId);
    if (e.status !== "PRIORITIZED" || !e.priority) throw conflict();
    await tx.$queryRaw`SELECT id FROM users WHERE id=${driverId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "userId" FROM driver_profiles WHERE "userId"=${driverId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM ambulances WHERE id=${ambulanceId}::uuid FOR UPDATE`;
    const eligible = await tx.driverProfile.findFirst({
      where: { ...eligibleDrivers(e.requiredType, new Date()), userId: driverId, ambulanceId },
      select: { userId: true },
    });
    if (!eligible) throw conflict();
    await transition(tx, driverId, ambulanceId, "RESERVED");
    const job = await tx.dispatch.create({ data: { emergencyId, driverId, ambulanceId, adminId } });
    await tx.emergencyRequest.update({
      where: { id: emergencyId },
      data: { status: "DISPATCHED" },
    });
    await audit(tx, adminId, job.id, "DISPATCH_CREATED");
    return job;
  });
}
export async function detail(raw: unknown, driverId?: string) {
  const id = uuid.parse(raw);
  const job = await prisma.dispatch.findFirst({
    where: { id, driverId },
    include: { trip: { select: { id: true, status: true } } },
  });
  if (!job) throw missing();
  return {
    ...job,
    needsReview: job.status === "ASSIGNED" && Date.now() - job.assignedAt.getTime() > 300000,
  };
}
export function respond(
  actor: string,
  raw: unknown,
  action: "accept" | "reject" | "withdraw",
  body: unknown,
) {
  const id = uuid.parse(raw);
  const accept = action === "accept",
    withdraw = action === "withdraw";
  const reason = accept ? null : reasonInput.parse(body).reason;
  if (accept) z.strictObject({}).parse(body === undefined ? {} : body);
  return atomic(async (tx) => {
    const ref = await tx.dispatch.findFirst({
      where: { id, driverId: withdraw ? undefined : actor },
      select: { emergencyId: true },
    });
    if (!ref) throw missing();
    const e = await lockEmergency(tx, ref.emergencyId);
    const job = await tx.dispatch.findUnique({ where: { id } });
    if (
      !job ||
      job.status !== "ASSIGNED" ||
      e.status !== "DISPATCHED" ||
      (!withdraw && job.driverId !== actor)
    )
      throw conflict();
    const now = new Date();
    const updated = await tx.dispatch.updateMany({
      where: { id, status: "ASSIGNED" },
      data: {
        status: accept ? "ACCEPTED" : withdraw ? "CANCELLED" : "REJECTED",
        respondedAt: withdraw ? null : now,
        endedAt: accept ? null : now,
        reason,
      },
    });
    if (updated.count !== 1) throw conflict();
    await transition(tx, job.driverId, job.ambulanceId, accept ? "ON_TRIP" : "AVAILABLE");
    await tx.emergencyRequest.update({
      where: { id: job.emergencyId },
      data: { status: accept ? "IN_PROGRESS" : "PRIORITIZED" },
    });
    if (accept)
      await tx.trip.create({
        data: { dispatchId: id, history: { create: { status: "ASSIGNED" } } },
      });
    await audit(
      tx,
      actor,
      id,
      accept ? "DISPATCH_ACCEPTED" : withdraw ? "DISPATCH_WITHDRAWN" : "DISPATCH_REJECTED",
    );
    return tx.dispatch.findUniqueOrThrow({
      where: { id },
      include: { trip: { select: { id: true, status: true } } },
    });
  });
}
