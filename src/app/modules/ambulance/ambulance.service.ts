import { z } from "zod";
import { AmbulanceStatus, AmbulanceType, Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../errors/AppError.js";

const registration = z
  .string()
  .trim()
  .max(64)
  .transform((s) => s.replace(/\s+/g, " ").toUpperCase())
  .pipe(
    z
      .string()
      .min(2)
      .max(40)
      .regex(/^[\p{L}\p{N}][\p{L}\p{N}\p{M} -]*$/u),
  );
const type = z.enum(AmbulanceType);
const status = z.enum(["AVAILABLE", "MAINTENANCE", "INACTIVE"]);
const create = z.strictObject({
  registration,
  type,
  status: z.enum(["AVAILABLE", "INACTIVE"]).default("INACTIVE"),
});
const edit = z
  .strictObject({
    registration: registration.optional(),
    type: type.optional(),
    status: status.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Provide a field to update");
const integer = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number);
const filters = z.strictObject({
  page: integer.pipe(z.int().max(100000)).default(1),
  limit: integer.pipe(z.int().max(100)).default(10),
  search: z.string().trim().min(1).max(40).optional(),
  type: type.optional(),
  status: z.enum(AmbulanceStatus).optional(),
});
const missing = () => new AppError(404, "Ambulance not found");
export async function list(query: unknown) {
  const { page, limit, search, type, status } = filters.parse(query);
  const where: Prisma.AmbulanceWhereInput = { deletedAt: null };
  if (search)
    where.registration = { contains: search.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" };
  if (type) where.type = type;
  if (status) where.status = status;
  const [total, data] = await prisma.$transaction(
    [
      prisma.ambulance.count({ where }),
      prisma.ambulance.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ],
    { isolationLevel: "RepeatableRead" },
  );
  return { meta: { page, limit, total, totalPages: Math.ceil(total / limit) }, data };
}
export async function detail(raw: unknown, driverId?: string) {
  const id = z.uuid().parse(raw);
  const row = await prisma.ambulance.findFirst({
    where: { id, deletedAt: null, ...(driverId ? { driver: { userId: driverId } } : {}) },
  });
  if (!row) throw missing();
  return row;
}
type Operation =
  | { action: "CREATE"; data: z.infer<typeof create> }
  | { action: "UPDATE"; id: string; data: z.infer<typeof edit> }
  | { action: "DELETE"; id: string };
export function add(actor: string, body: unknown) {
  return write(actor, { action: "CREATE", data: create.parse(body) });
}
export function update(actor: string, id: unknown, body: unknown) {
  return write(actor, { action: "UPDATE", id: z.uuid().parse(id), data: edit.parse(body) });
}
export function remove(actor: string, id: unknown) {
  return write(actor, { action: "DELETE", id: z.uuid().parse(id) });
}
async function write(actorId: string, op: Operation) {
  try {
    return await prisma.$transaction(
      async (tx) => {
        const audit = async (entityId: string) => {
          await tx.auditLog.create({
            data: { actorId, entityId, entityType: "Ambulance", action: "AMBULANCE_" + op.action },
          });
        };
        if (op.action === "CREATE") {
          const row = await tx.ambulance.create({ data: op.data });
          await audit(row.id);
          return row;
        }
        const id = op.id;
        await tx.$queryRaw`SELECT id FROM ambulances WHERE id = ${id}::uuid FOR UPDATE`;
        const current = await tx.ambulance.findFirst({
          where: { id, deletedAt: null },
          include: {
            driver: { select: { userId: true } },
            dispatches: {
              where: { status: { in: ["ASSIGNED", "ACCEPTED"] } },
              take: 1,
              select: { id: true },
            },
          },
        });
        if (!current) throw missing();
        if (
          current.status === "RESERVED" ||
          current.status === "ON_TRIP" ||
          current.dispatches.length
        )
          throw new AppError(409, "Ambulance is in use");
        if (op.action === "DELETE" && current.driver)
          throw new AppError(409, "Unassign the driver first");
        if (op.action === "UPDATE") {
          const next = op.data.status;
          if (
            next &&
            next !== current.status &&
            next !== "AVAILABLE" &&
            current.status !== "AVAILABLE"
          )
            throw new AppError(409, "Invalid ambulance status transition");
        }
        const row = await tx.ambulance.update({
          where: { id },
          data: op.action === "DELETE" ? { deletedAt: new Date(), status: "INACTIVE" } : op.data,
        });
        await audit(id);
        return row;
      },
      { timeout: 15000 },
    );
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
      throw new AppError(409, "Registration already exists");
    throw error;
  }
}
