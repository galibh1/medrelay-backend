import { recommend } from "./matching.service.js";
import { Router } from "express";
import { requireAuth, type ProtectedHandler } from "../auth/session.routes.js";
import { requireRole } from "../../middleware/requireRole.js";
import * as service from "./emergency.service.js";

export const emergencyRoutes: Router = Router();
const patient = requireRole("PATIENT"),
  admin = requireRole("ADMIN"),
  either = requireRole("PATIENT", "ADMIN");
emergencyRoutes.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
}, requireAuth);
const create: ProtectedHandler = async (req, res) => {
  const data = await service.create(res.locals.identity.userId, req.body);
  res.status(201).json({ success: true, message: "Emergency request created successfully", data });
};
const list: ProtectedHandler = async (req, res) => {
  const { user, userId } = res.locals.identity;
  const result = await service.list(req.query, user.role === "PATIENT" ? userId : undefined);
  res.json({ success: true, message: "Emergencies retrieved", ...result });
};
const detail: ProtectedHandler = async (req, res) => {
  const { user, userId } = res.locals.identity;
  const data = await service.detail(req.params.id, user.role === "PATIENT" ? userId : undefined);
  res.json({ success: true, message: "Emergency retrieved", data });
};
const priority: ProtectedHandler = async (req, res) => {
  const data = await service.prioritize(res.locals.identity.userId, req.params.id, req.body);
  res.json({ success: true, message: "Priority assigned", data });
};
const cancel: ProtectedHandler = async (req, res) => {
  const { user, userId } = res.locals.identity;
  const data = await service.cancel(userId, user.role === "ADMIN", req.params.id, req.body);
  res.json({ success: true, message: "Emergency cancelled", data });
};
emergencyRoutes.post("/", patient, create);
emergencyRoutes.get("/", admin, list);
emergencyRoutes.get("/me", patient, list);
emergencyRoutes.get("/:id", either, detail);
emergencyRoutes.patch("/:id/priority", admin, priority);
emergencyRoutes.patch("/:id/cancel", either, cancel);
emergencyRoutes.get("/:id/recommendations", admin, async (req, res) => {
  const data = await recommend(req.params.id, req.query);
  res.json({ success: true, message: "Ambulance recommendations retrieved", data });
});
