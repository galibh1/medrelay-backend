import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../errors/AppError.js";
import type { Prisma, AmbulanceType } from "../../../generated/prisma/client.js";

const filters = z.strictObject({
  limit: z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .pipe(z.int().max(20))
    .default(5),
});
const radians = Math.PI / 180;
function distance(lat: number, lon: number, x: number, y: number) {
  const h =
    Math.sin(((x - lat) * radians) / 2) ** 2 +
    Math.cos(lat * radians) * Math.cos(x * radians) * Math.sin(((y - lon) * radians) / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h))));
}
// Reuse inside dispatch after locking the emergency, driver and vehicle.
export function eligibleDrivers(
  type: AmbulanceType | null,
  now: Date,
): Prisma.DriverProfileWhereInput {
  const free: Prisma.DispatchListRelationFilter = {
    none: { status: { in: ["ASSIGNED", "ACCEPTED"] } },
  };
  return {
    status: "AVAILABLE",
    user: { role: "DRIVER", status: "ACTIVE", deletedAt: null },
    latitude: { not: null },
    longitude: { not: null },
    locatedAt: { gte: new Date(now.getTime() - 300000), lte: now },
    dispatches: free,
    ambulance: {
      is: { deletedAt: null, status: "AVAILABLE", ...(type ? { type } : {}), dispatches: free },
    },
  };
}
export async function recommend(raw: unknown, query: unknown) {
  const id = z.uuid().parse(raw);
  const { limit } = filters.parse(query);
  const { incident, drivers } = await prisma.$transaction(
    async (tx) => {
      const incident = await tx.emergencyRequest.findUnique({
        where: { id },
        select: { status: true, requiredType: true, latitude: true, longitude: true },
      });
      if (!incident) throw new AppError(404, "Emergency not found");
      if (incident.status !== "PRIORITIZED")
        throw new AppError(409, "Recommendations require a prioritized emergency");
      const drivers = await tx.driverProfile.findMany({
        where: eligibleDrivers(incident.requiredType, new Date()),
        select: {
          userId: true,
          latitude: true,
          longitude: true,
          locatedAt: true,
          ambulance: { select: { id: true, registration: true, type: true } },
        },
      });
      return { incident, drivers };
    },
    { isolationLevel: "RepeatableRead" },
  );
  // Rank before rounding. The list is advisory and makes no reservations.
  return drivers
    .flatMap(({ userId, latitude, longitude, locatedAt, ambulance }) => {
      if (latitude === null || longitude === null || !locatedAt || !ambulance) return [];
      return [
        {
          driverId: userId,
          ambulanceId: ambulance.id,
          registration: ambulance.registration,
          type: ambulance.type,
          locatedAt,
          distanceKm: distance(incident.latitude, incident.longitude, latitude, longitude),
        },
      ];
    })
    .sort((a, b) => a.distanceKm - b.distanceKm || a.ambulanceId.localeCompare(b.ambulanceId))
    .slice(0, limit)
    .map((row) => ({ ...row, distanceKm: Number(row.distanceKm.toFixed(3)) }));
}
