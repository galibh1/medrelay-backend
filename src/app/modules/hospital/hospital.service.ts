import { z } from "zod";
import { Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../errors/AppError.js";

const create = z.strictObject({
  name: z.string().trim().min(2).max(160),
  address: z.string().trim().min(3).max(300),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  isActive: z.boolean().optional(),
});
const edit = create.partial().refine((v) => Object.keys(v).length > 0, "Provide a field to update");
const integer = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number);
const filters = z.strictObject({
  page: integer.pipe(z.int().max(100000)).default(1),
  limit: integer.pipe(z.int().max(100)).default(10),
  search: z.string().trim().min(1).max(40).optional(),
  isActive: z.enum(["true", "false"]).optional(),
});
const missing = () => new AppError(404, "Hospital not found");
export async function list(query: unknown, admin: boolean) {
  const { page, limit, search, isActive } = filters.parse(query);
  const where: Prisma.HospitalWhereInput = { deletedAt: null };
  if (!admin || isActive !== undefined) where.isActive = !admin || isActive === "true";
  if (!admin && isActive === "false") throw new AppError(403, "Administrator access required");
  if (search) {
    const match = { contains: search.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const };
    where.OR = [{ name: match }, { address: match }];
  }
  const [total, data] = await prisma.$transaction(
    async (tx) => {
      const total = await tx.hospital.count({ where });
      const data = await tx.hospital.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * limit,
        take: limit,
      });
      return [total, data] as const;
    },
    { isolationLevel: "RepeatableRead", maxWait: 15000, timeout: 10000 },
  );
  return { meta: { page, limit, total, totalPages: Math.ceil(total / limit) }, data };
}
export async function detail(raw: unknown, admin: boolean) {
  const id = z.uuid().parse(raw);
  const row = await prisma.hospital.findFirst({
    where: { id, deletedAt: null, ...(admin ? {} : { isActive: true }) },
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
  return prisma.$transaction(async (tx) => {
    if (op.action !== "CREATE") {
      const rows = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM hospitals WHERE id = ${op.id}::uuid AND "deletedAt" IS NULL FOR UPDATE`;
      if (!rows.length) throw missing();
      const trip = await tx.trip.findFirst({
        where: { hospitalId: op.id, status: { notIn: ["COMPLETED", "CANCELLED"] } },
        select: { id: true },
      });
      if (trip) throw new AppError(409, "Hospital is assigned to an active trip");
    }
    const row =
      op.action === "CREATE"
        ? await tx.hospital.create({ data: op.data })
        : await tx.hospital.update({
            where: { id: op.id },
            data: op.action === "DELETE" ? { deletedAt: new Date(), isActive: false } : op.data,
          });
    await tx.auditLog.create({
      data: { actorId, action: "HOSPITAL_" + op.action, entityType: "Hospital", entityId: row.id },
    });
    return row;
  });
}
