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
