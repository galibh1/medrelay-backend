import { z } from "zod";
import {
  Prisma,
  TripStatus,
  type Role,
  type AmbulanceType,
} from "../../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../errors/AppError.js";

type Viewer = { userId: string; user: { role: Role } };
const missing = () => new AppError(404, "Trip not found");
const conflict = () => new AppError(409, "Trip transition is not available");
const next: Partial<Record<TripStatus, TripStatus>> = {
  ASSIGNED: "EN_ROUTE_TO_PICKUP",
  EN_ROUTE_TO_PICKUP: "ARRIVED_AT_PICKUP",
  ARRIVED_AT_PICKUP: "PATIENT_PICKED_UP",
  PATIENT_PICKED_UP: "EN_ROUTE_TO_HOSPITAL",
  EN_ROUTE_TO_HOSPITAL: "ARRIVED_AT_HOSPITAL",
  ARRIVED_AT_HOSPITAL: "COMPLETED",
};
// Fictional demo fare in USD cents. Never accept an amount from the client.
const surcharge: Record<AmbulanceType, number> = { BASIC: 0, ADVANCED: 1000, ICU: 3000 };
const integer = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number);
const filters = z.strictObject({
  page: integer.pipe(z.int().max(100000)).default(1),
  limit: integer.pipe(z.int().max(100)).default(10),
  status: z.enum(TripStatus).optional(),
});
function scope({ userId, user }: Viewer): Prisma.TripWhereInput {
  switch (user.role) {
    case "ADMIN":
      return {};
    case "DRIVER":
      return { dispatch: { driverId: userId } };
    case "PATIENT":
      return { dispatch: { emergency: { patientId: userId } } };
    default:
      throw new AppError(403, "Access denied");
  }
}
export async function list(viewer: Viewer, query: unknown) {
  const { page, limit, status } = filters.parse(query);
  const where = { ...scope(viewer), status };
  const [total, data] = await prisma.$transaction(
    [
      prisma.trip.count({ where }),
      prisma.trip.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit,
        skip: (page - 1) * limit,
      }),
    ],
    { isolationLevel: "RepeatableRead" },
  );
  return { data, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}
export async function read(viewer: Viewer, raw: unknown) {
  const row = await prisma.trip.findFirst({
    where: { id: z.uuid().parse(raw), ...scope(viewer) },
    include: {
      history: {
        orderBy: [{ createdAt: "asc" }, { status: "asc" }],
        select: { status: true, createdAt: true },
      },
      hospital: {
        select: { id: true, name: true, address: true, latitude: true, longitude: true },
      },
      invoice: viewer.user.role !== "DRIVER",
    },
  });
  if (!row) throw missing();
  return row;
}
export async function change(
  actorId: string,
  raw: unknown,
  action: "status" | "hospital",
  body: unknown,
) {
  const id = z.uuid().parse(raw);
  const input =
    action === "status"
      ? z.strictObject({ status: z.enum(TripStatus) }).parse(body)
      : z.strictObject({ hospitalId: z.uuid() }).parse(body);
  return prisma.$transaction(
    async (tx) => {
      const ref = await tx.trip.findFirst({
        where: { id, dispatch: { driverId: actorId } },
        select: { dispatch: { select: { emergencyId: true } } },
      });
      if (!ref) throw missing();
      // Cancellation and pickup must take the same first lock.
      const emergencyId = ref.dispatch.emergencyId;
      await tx.$queryRaw`SELECT id FROM emergency_requests WHERE id=${emergencyId}::uuid FOR UPDATE`;
      const trip = await tx.trip.findFirst({
        where: {
          id,
          dispatch: {
            driverId: actorId,
            status: "ACCEPTED",
            emergencyId,
            emergency: { status: "IN_PROGRESS" },
          },
        },
        include: { dispatch: { include: { ambulance: { select: { type: true } } } } },
      });
      if (!trip) throw conflict();
      const audit = async (action: string) =>
        tx.auditLog.create({
          data: { actorId, entityType: "Trip", entityId: id, action, metadata: input },
        });
      const hospitalId = "hospitalId" in input ? input.hospitalId : trip.hospitalId;
      if ("hospitalId" in input && (trip.status !== "PATIENT_PICKED_UP" || trip.hospitalId))
        throw conflict();
      if ("status" in input && next[trip.status] !== input.status) throw conflict();
      if ("hospitalId" in input || input.status === "EN_ROUTE_TO_HOSPITAL") {
        if (!hospitalId) throw new AppError(409, "Select an active hospital first");
        const rows = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM hospitals WHERE id=${hospitalId}::uuid AND "isActive" AND "deletedAt" IS NULL FOR UPDATE`;
        if (!rows.length) throw new AppError(404, "Active hospital not found");
      }
      if ("hospitalId" in input) {
        const result = await tx.trip.update({ where: { id }, data: input });
        await audit("HOSPITAL_SELECTED");
        return result;
      }
      const { status } = input;
      const now = new Date();
      const result = await tx.trip.update({
        where: { id },
        data: {
          status,
          ...(status === "COMPLETED" ? { completedAt: now } : {}),
          history: { create: { status } },
        },
      });
      if (status === "COMPLETED") {
        const { driverId, ambulanceId, ambulance } = trip.dispatch;
        const updates = [
          await tx.dispatch.updateMany({
            where: { id: trip.dispatchId, status: "ACCEPTED" },
            data: { status: "COMPLETED", endedAt: now },
          }),
          await tx.emergencyRequest.updateMany({
            where: { id: emergencyId, status: "IN_PROGRESS" },
            data: { status: "COMPLETED" },
          }),
          await tx.driverProfile.updateMany({
            where: { userId: driverId, ambulanceId, status: "ON_TRIP" },
            data: { status: "AVAILABLE" },
          }),
          await tx.ambulance.updateMany({
            where: { id: ambulanceId, status: "ON_TRIP", deletedAt: null },
            data: { status: "AVAILABLE" },
          }),
        ];
        if (updates.some((r) => r.count !== 1)) throw conflict();
        await tx.invoice.create({
          data: {
            tripId: id,
            amountMinor: 2000 + surcharge[ambulance.type],
            currency: "USD",
            status: "UNPAID",
          },
        });
      }
      await audit(status === "COMPLETED" ? "TRIP_COMPLETED" : "TRIP_STATUS_CHANGED");
      return result;
    },
    { timeout: 15000, isolationLevel: "ReadCommitted" },
  );
}
