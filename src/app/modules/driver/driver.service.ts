import { z } from "zod";
import { DriverStatus, DispatchStatus, Prisma } from "../../../generated/prisma/client.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import { hashPassword } from "../../utils/password.js";
import { registerSchema } from "../auth/auth.validation.js";

const createSchema = registerSchema.extend({
  licenseNumber: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9 -]{2,49}$/),
  ambulanceId: z.uuid(),
});
const int = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number);
const paging = z.strictObject({
  page: int.pipe(z.int().max(100000)).default(1),
  limit: int.pipe(z.int().max(100)).default(10),
});
const select = {
  userId: true,
  licenseNumber: true,
  status: true,
  ambulanceId: true,
  latitude: true,
  longitude: true,
  locatedAt: true,
  createdAt: true,
  user: { select: { name: true, email: true, phone: true, status: true } },
  ambulance: { select: { registration: true, status: true, type: true } },
} as const;
const meta = (page: number, limit: number, total: number) => ({
  page,
  limit,
  total,
  totalPages: Math.ceil(total / limit),
});
export async function create(actorId: string, body: unknown) {
  const { name, email, password, phone, licenseNumber, ambulanceId } = createSchema.parse(body);
  const passwordHash = await hashPassword(password);
  try {
    return await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM ambulances WHERE id=${ambulanceId}::uuid FOR UPDATE`;
        const vehicle = await tx.ambulance.findFirst({
          where: { id: ambulanceId, deletedAt: null },
          include: { driver: { select: { userId: true } } },
        });
        if (!vehicle) throw new AppError(404, "Ambulance not found");
        if (vehicle.driver || vehicle.status !== "AVAILABLE")
          throw new AppError(409, "Choose an available unpaired ambulance");
        const user = await tx.user.create({
          data: { name, email, passwordHash, phone: phone ?? null, role: "DRIVER" },
          select: { id: true },
        });
        const data = await tx.driverProfile.create({
          data: { userId: user.id, licenseNumber, ambulanceId, status: "OFFLINE" },
          select,
        });
        await tx.auditLog.create({
          data: {
            actorId,
            action: "DRIVER_CREATED",
            entityType: "DriverProfile",
            entityId: user.id,
            metadata: { ambulanceId },
          },
        });
        return data;
      },
      { timeout: 15000 },
    );
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")
      throw new AppError(409, "Email, license or ambulance already assigned");
    throw e;
  }
}
export async function list(query: unknown) {
  const { page, limit, status, search } = paging
    .extend({
      status: z.enum(DriverStatus).optional(),
      search: z.string().trim().min(1).max(100).optional(),
    })
    .parse(query);
  const where: Prisma.DriverProfileWhereInput = { user: { deletedAt: null, role: "DRIVER" } };
  if (status) where.status = status;
  if (search) {
    const filter = { contains: search.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const };
    where.OR = [{ user: { name: filter } }, { user: { email: filter } }, { licenseNumber: filter }];
  }
  const [total, data] = await prisma.$transaction(
    [
      prisma.driverProfile.count({ where }),
      prisma.driverProfile.findMany({
        where,
        select,
        orderBy: [{ createdAt: "desc" }, { userId: "asc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ],
    { isolationLevel: "RepeatableRead" },
  );
  return { meta: meta(page, limit, total), data };
}
export async function detail(id: unknown, owner?: string) {
  const userId = z.uuid().parse(id).toLowerCase();
  if (owner && owner !== userId) throw new AppError(403, "Access denied");
  const data = await prisma.driverProfile.findFirst({
    where: { userId, user: { deletedAt: null, role: "DRIVER" } },
    select,
  });
  if (!data) throw new AppError(404, "Driver not found");
  return data;
}
export async function assignments(driverId: string, query: unknown) {
  const { page, limit, status } = paging
    .extend({ status: z.enum(DispatchStatus).optional() })
    .parse(query);
  const where: Prisma.DispatchWhereInput = { driverId, status };
  const [total, data] = await prisma.$transaction(
    [
      prisma.dispatch.count({ where }),
      prisma.dispatch.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ assignedAt: "desc" }, { id: "asc" }],
        select: {
          id: true,
          emergencyId: true,
          ambulanceId: true,
          status: true,
          assignedAt: true,
          respondedAt: true,
          endedAt: true,
        },
      }),
    ],
    { isolationLevel: "RepeatableRead" },
  );
  return { meta: meta(page, limit, total), data };
}
export async function modify(userId: string, body: unknown, kind: "location" | "availability") {
  const input =
    kind === "location"
      ? z
          .strictObject({
            latitude: z.number().min(-90).max(90),
            longitude: z.number().min(-180).max(180),
          })
          .parse(body)
      : z.strictObject({ status: z.enum(["AVAILABLE", "OFFLINE"]) }).parse(body);
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id=${userId}::uuid FOR UPDATE`;
      const current = await tx.driverProfile.findFirst({
        where: { userId, user: { status: "ACTIVE", role: "DRIVER", deletedAt: null } },
        include: { ambulance: true },
      });
      if (!current) throw new AppError(403, "Active driver required");
      if ("status" in input) {
        if (current.status === "ON_TRIP" || current.status === "RESERVED")
          throw new AppError(409, "Dispatch controls current availability");
        if (input.status === "AVAILABLE") {
          if (
            !current.ambulance ||
            current.ambulance.deletedAt ||
            current.ambulance.status !== "AVAILABLE"
          )
            throw new AppError(409, "Available ambulance required");
          if (
            !current.locatedAt ||
            current.latitude === null ||
            current.longitude === null ||
            Date.now() - current.locatedAt.getTime() > 300000
          )
            throw new AppError(409, "Update location first");
        }
      }
      const result = await tx.driverProfile.updateMany({
        where: { userId, status: current.status },
        data: "status" in input ? input : { ...input, locatedAt: new Date() },
      });
      if (result.count !== 1) throw new AppError(409, "Driver state changed. Retry");
      if ("status" in input && input.status !== current.status)
        await tx.auditLog.create({
          data: {
            actorId: userId,
            entityType: "DriverProfile",
            entityId: userId,
            action: "DRIVER_AVAILABILITY_CHANGED",
            metadata: { from: current.status, to: input.status },
          },
        });
      return tx.driverProfile.findUniqueOrThrow({
        where: { userId },
        select: { userId: true, status: true, latitude: true, longitude: true, locatedAt: true },
      });
    },
    { timeout: 15000 },
  );
}
