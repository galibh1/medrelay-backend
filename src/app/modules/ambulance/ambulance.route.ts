import { Router } from "express";
import { requireAuth, type ProtectedHandler } from "../auth/session.routes.js";
import { requireRole } from "../../middleware/requireRole.js";
import * as fleet from "./ambulance.service.js";

export const ambulanceRoutes: Router = Router();
const admin = requireRole("ADMIN");
ambulanceRoutes.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
}, requireAuth);
const create: ProtectedHandler = async (req, res) => {
  const data = await fleet.add(res.locals.identity.userId, req.body);
  res.status(201).json({ success: true, message: "Ambulance created", data });
};
const get: ProtectedHandler = async (req, res) => {
  const { user, userId } = res.locals.identity;
  const data = await fleet.detail(req.params.id, user.role === "DRIVER" ? userId : undefined);
  res.json({ success: true, message: "Ambulance retrieved", data });
};
const edit: ProtectedHandler = async (req, res) => {
  const data = await fleet.update(res.locals.identity.userId, req.params.id, req.body);
  res.json({ success: true, message: "Ambulance updated", data });
};
const remove: ProtectedHandler = async (req, res) => {
  await fleet.remove(res.locals.identity.userId, req.params.id);
  res.json({ success: true, message: "Ambulance deleted", data: null });
};
ambulanceRoutes.post("/", admin, create);
ambulanceRoutes.get("/", admin, async (req, res) => {
  const result = await fleet.list(req.query);
  res.json({ success: true, message: "Ambulances retrieved successfully", ...result });
});
ambulanceRoutes.get("/:id", requireRole("ADMIN", "DRIVER"), get);
ambulanceRoutes.patch("/:id", admin, edit);
ambulanceRoutes.delete("/:id", admin, remove);
