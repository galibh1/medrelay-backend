import { z } from "zod";
import {
  AmbulanceType,
  Priority,
  EmergencyStatus,
  Prisma,
} from "../../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../errors/AppError.js";

type Tx = Prisma.TransactionClient;
const missing = () => new AppError(404, "Emergency not found");
const conflict = () => new AppError(409, "Emergency cannot be changed at this stage");
const input = z.strictObject({
  pickupAddress: z.string().trim().min(3).max(300),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  contactNumber: z
    .string()
    .trim()
    .regex(/^\+?[0-9]{8,15}$/),
  description: z.string().trim().min(3).max(1000),
  requiredType: z.enum(AmbulanceType).optional(),
});
const integer = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number);
const filters = z.strictObject({
  page: integer.pipe(z.int().max(100000)).default(1),
  limit: integer.pipe(z.int().max(100)).default(10),
  priority: z.enum(Priority).optional(),
  status: z.enum(EmergencyStatus).optional(),
  sortBy: z.enum(["createdAt", "priority"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
});
async function log(tx: Tx, actorId: string, action: string, entityId: string) {
  await tx.auditLog.create({ data: { actorId, action, entityId, entityType: "EmergencyRequest" } });
}
export async function create(patientId: string, body: unknown) {
  const data = input.parse(body);
  try {
    return await prisma.$transaction(async (tx) => {
      const row = await tx.emergencyRequest.create({ data: { ...data, patientId } });
      await log(tx, patientId, "EMERGENCY_CREATED", row.id);
      return row;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")
      throw new AppError(409, "You already have an active emergency");
    throw e;
  }
}
export async function list(query: unknown, patientId?: string) {
  const { page, limit, status, priority, sortBy, sortOrder } = filters.parse(query);
  const where: Prisma.EmergencyRequestWhereInput = { patientId, status, priority };
  // PostgreSQL enum order is CRITICAL through LOW. Pending requests have null priority.
  const byPriority = (sortBy ?? (patientId ? "createdAt" : "priority")) === "priority";
  const orderBy: Prisma.EmergencyRequestOrderByWithRelationInput[] = byPriority
    ? [
        { priority: { sort: sortOrder ?? "asc", nulls: "last" } },
        { createdAt: "asc" },
        { id: "asc" },
      ]
    : [{ createdAt: sortOrder ?? "desc" }, { id: "asc" }];
  const [total, data] = await prisma.$transaction(
    [
      prisma.emergencyRequest.count({ where }),
      prisma.emergencyRequest.findMany({ where, orderBy, take: limit, skip: (page - 1) * limit }),
    ],
    { isolationLevel: "RepeatableRead" },
  );
  return { data, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}
export async function detail(raw: unknown, patientId?: string) {
  const id = z.uuid().parse(raw);
  const row = await prisma.emergencyRequest.findFirst({ where: { id, patientId } });
  if (!row) throw missing();
  return row;
}
async function lock(tx: Tx, id: string, patientId?: string) {
  await tx.$queryRaw`SELECT id FROM emergency_requests WHERE id=${id}::uuid FOR UPDATE`;
  const row = await tx.emergencyRequest.findFirst({ where: { id, patientId } });
  if (!row) throw missing();
  return row;
}
export function prioritize(actor: string, raw: unknown, body: unknown) {
  const id = z.uuid().parse(raw);
  const { priority } = z.strictObject({ priority: z.enum(Priority) }).parse(body);
  return prisma.$transaction(async (tx) => {
    const row = await lock(tx, id);
    if (row.status !== "PENDING") throw conflict();
    const updated = await tx.emergencyRequest.update({
      where: { id },
      data: { priority, status: "PRIORITIZED" },
    });
    await log(tx, actor, "PRIORITY_ASSIGNED", id);
    return updated;
  });
}
async function release(tx: Tx, emergencyId: string, accepted: boolean, reason?: string) {
  const dispatch = await tx.dispatch.findFirst({
    where: { emergencyId, status: accepted ? "ACCEPTED" : "ASSIGNED" },
    include: { trip: true },
  });
  if (!dispatch) throw conflict();
  const { trip, driverId, ambulanceId } = dispatch;
  if (accepted) {
    if (!trip) throw conflict();
    const changed = await tx.trip.updateMany({
      where: {
        id: trip.id,
        status: { in: ["ASSIGNED", "EN_ROUTE_TO_PICKUP", "ARRIVED_AT_PICKUP"] },
      },
      data: { status: "CANCELLED" },
    });
    if (!changed.count) throw conflict();
    await tx.tripStatusHistory.create({ data: { tripId: trip.id, status: "CANCELLED" } });
  } else if (trip) throw conflict();
  const ended = await tx.dispatch.updateMany({
    where: { id: dispatch.id, status: dispatch.status },
    data: { status: "CANCELLED", endedAt: new Date(), reason },
  });
  const status = accepted ? "ON_TRIP" : "RESERVED";
  const driver = await tx.driverProfile.updateMany({
    where: { userId: driverId, status, ambulanceId },
    data: { status: "AVAILABLE" },
  });
  const vehicle = await tx.ambulance.updateMany({
    where: { id: ambulanceId, status, deletedAt: null },
    data: { status: "AVAILABLE" },
  });
  if (!ended.count || !driver.count || !vehicle.count) throw conflict();
}
export function cancel(actor: string, admin: boolean, raw: unknown, body: unknown) {
  const id = z.uuid().parse(raw);
  const { reason } = z
    .strictObject({ reason: z.string().trim().min(3).max(500).optional() })
    .parse(body === undefined ? {} : body);
  if (admin && !reason) throw new AppError(400, "Cancellation reason required");
  return prisma.$transaction(async (tx) => {
    const row = await lock(tx, id, admin ? undefined : actor);
    if (row.status === "DISPATCHED" || row.status === "IN_PROGRESS")
      await release(tx, id, row.status === "IN_PROGRESS", reason);
    else if (row.status !== "PENDING" && row.status !== "PRIORITIZED") throw conflict();
    const updated = await tx.emergencyRequest.update({
      where: { id },
      data: { status: "CANCELLED", cancellationReason: reason ?? null },
    });
    await log(tx, actor, "EMERGENCY_CANCELLED", id);
    return updated;
  });
}
