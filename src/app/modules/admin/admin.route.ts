import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import type { ProtectedHandler } from "../auth/session.routes.js";
import { changeStatus } from "./status.service.js";
import { Router } from "express";
import { requireAuth } from "../auth/session.routes.js";
import { requireRole } from "../../middleware/requireRole.js";
import { listUsers } from "./admin.service.js";

export const adminRoutes: Router = Router();
adminRoutes.use(
  (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  },
  requireAuth,
  requireRole("ADMIN"),
);
adminRoutes.get("/users", async (req, res) => {
  const result = await listUsers(req.query);
  res.json({ success: true, message: "Users retrieved successfully", ...result });
});

const updateStatus: ProtectedHandler = async (req, res) => {
  const { userId, sid } = res.locals.identity;
  const data = await changeStatus(userId, sid, req.params.id, req.body);
  res.json({ success: true, message: "User status saved", data });
};
adminRoutes.patch("/users/:id/status", updateStatus);

adminRoutes.get("/statistics", async (_req, res) => {
  const [emergencies, trips, ambulances, drivers, payments] = await prisma.$transaction(
    [
      prisma.emergencyRequest.groupBy({ by: ["status"], orderBy: { status: "asc" }, _count: true }),
      prisma.trip.groupBy({ by: ["status"], orderBy: { status: "asc" }, _count: true }),
      prisma.ambulance.groupBy({
        by: ["status"],
        orderBy: { status: "asc" },
        where: { deletedAt: null },
        _count: true,
      }),
      prisma.driverProfile.groupBy({
        by: ["status"],
        orderBy: { status: "asc" },
        where: { user: { deletedAt: null, status: "ACTIVE" } },
        _count: true,
      }),
      prisma.payment.groupBy({
        by: ["status", "currency"],
        orderBy: [{ status: "asc" }, { currency: "asc" }],
        _count: true,
        _sum: { amountMinor: true },
      }),
    ],
    { isolationLevel: "RepeatableRead" },
  );
  res.json({
    success: true,
    message: "Statistics retrieved",
    data: { emergencies, trips, ambulances, drivers, payments },
  });
});

const positive = z
  .string()
  .regex(/^[1-9]\d{0,5}$/)
  .transform(Number);
const auditQuery = z.strictObject({
  page: positive.default(1),
  limit: positive.pipe(z.int().max(100)).default(20),
  action: z.string().trim().min(1).max(100).optional(),
  actorId: z.uuid().optional(),
});
adminRoutes.get("/audit-logs", async (req, res) => {
  const { page, limit, ...where } = auditQuery.parse(req.query);
  const [total, data] = await prisma.$transaction(
    [
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        select: {
          id: true,
          action: true,
          actorId: true,
          entityType: true,
          entityId: true,
          createdAt: true,
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ],
    { isolationLevel: "RepeatableRead" },
  );
  res.json({
    success: true,
    message: "Audit events retrieved",
    data,
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
  });
});
