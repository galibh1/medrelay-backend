import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { requireAuth, type ProtectedHandler } from "../auth/session.routes.js";
import { requireRole } from "../../middleware/requireRole.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import { checkout, receive } from "./payment.service.js";

export const webhook: RequestHandler = async (req, res) => {
  await receive(req.body, req.get("stripe-signature"));
  res.json({ received: true });
};
export const paymentRoutes: Router = Router();
export const adminPayments: Router = Router();
const privateResponse: RequestHandler = (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
};
paymentRoutes.use(privateResponse);
paymentRoutes.get("/success", (_req, res) => {
  res.json({
    success: true,
    message: "Checkout returned. Check your authenticated payment status for confirmation.",
  });
});
paymentRoutes.get("/cancel", (_req, res) => {
  res.json({ success: true, message: "Checkout left. You can return to an open session." });
});
const start: ProtectedHandler = async (req, res) => {
  const { invoiceId } = z.strictObject({ invoiceId: z.uuid() }).parse(req.body);
  const data = await checkout(invoiceId, res.locals.identity.userId);
  res.json({ success: true, message: "Checkout ready", data });
};
const select = {
  id: true,
  invoiceId: true,
  amountMinor: true,
  currency: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  expiresAt: true,
} as const;
const details: ProtectedHandler = async (req, res) => {
  const { user, userId } = res.locals.identity;
  const id = z.uuid().parse(req.params.id);
  const data = await prisma.payment.findFirst({
    where: {
      id,
      ...(user.role === "ADMIN"
        ? {}
        : { invoice: { trip: { dispatch: { emergency: { patientId: userId } } } } }),
    },
    select,
  });
  if (!data) throw new AppError(404, "Payment not found");
  res.json({ success: true, message: "Payment retrieved", data });
};
paymentRoutes.post("/checkout", requireAuth, requireRole("PATIENT"), start);
paymentRoutes.get("/:id", requireAuth, requireRole("PATIENT", "ADMIN"), details);
adminPayments.use(privateResponse, requireAuth, requireRole("ADMIN"));
adminPayments.get("/", async (req, res) => {
  const { page, limit, status } = z
    .strictObject({
      page: z
        .string()
        .regex(/^[1-9]\d{0,5}$/)
        .transform(Number)
        .default(1),
      limit: z
        .string()
        .regex(/^[1-9]\d?$|^100$/)
        .transform(Number)
        .default(20),
      status: z.enum(["PENDING", "PROCESSING", "PAID", "EXPIRED", "FAILED", "REFUNDED"]).optional(),
    })
    .parse(req.query);
  const where = status ? { status } : {};
  const [total, data] = await prisma.$transaction([
    prisma.payment.count({ where }),
    prisma.payment.findMany({
      where,
      select,
      take: limit,
      skip: (page - 1) * limit,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }),
  ]);
  res.json({ success: true, message: "Payments retrieved", data, meta: { page, limit, total } });
});
