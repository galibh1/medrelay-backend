import { z } from "zod";
import { Role, UserStatus, type Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";

const positive = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number);
const querySchema = z.strictObject({
  page: positive.pipe(z.int().max(100000)).default(1),
  limit: positive.pipe(z.int().max(100)).default(10),
  role: z.enum(Role).optional(),
  status: z.enum(UserStatus).optional(),
  search: z.string().trim().min(1).max(100).optional(),
});

export async function listUsers(query: unknown) {
  const { page, limit, role, status, search } = querySchema.parse(query);
  const where: Prisma.UserWhereInput = { deletedAt: null };
  if (role) where.role = role;
  if (status) where.status = status;
  if (search) {
    const contains = search.replace(/[\\%_]/g, "\\$&");
    where.OR = [
      { name: { contains, mode: "insensitive" } },
      { email: { contains, mode: "insensitive" } },
    ];
  }
  const [total, data] = await prisma.$transaction(
    [
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          status: true,
          isEmailVerified: true,
          createdAt: true,
        },
      }),
    ],
    { isolationLevel: "RepeatableRead" },
  );
  return { meta: { page, limit, total, totalPages: Math.ceil(total / limit) }, data };
}
