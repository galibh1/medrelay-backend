import { Router } from "express";
import { requireAuth, type ProtectedHandler } from "../auth/session.routes.js";
import { requireRole } from "../../middleware/requireRole.js";
import * as directory from "./hospital.service.js";

export const hospitalRoutes: Router = Router();
const admin = requireRole("ADMIN");
hospitalRoutes.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
}, requireAuth);
const create: ProtectedHandler = async (req, res) => {
  const data = await directory.add(res.locals.identity.userId, req.body);
  res.status(201).json({ success: true, message: "Hospital created", data });
};
const get: ProtectedHandler = async (req, res) => {
  const { user } = res.locals.identity;
  const data = await directory.detail(req.params.id, user.role === "ADMIN");
  res.json({ success: true, message: "Hospital retrieved", data });
};
const edit: ProtectedHandler = async (req, res) => {
  const data = await directory.update(res.locals.identity.userId, req.params.id, req.body);
  res.json({ success: true, message: "Hospital updated", data });
};
const remove: ProtectedHandler = async (req, res) => {
  await directory.remove(res.locals.identity.userId, req.params.id);
  res.json({ success: true, message: "Hospital deleted", data: null });
};
hospitalRoutes.post("/", admin, create);
const list: ProtectedHandler = async (req, res) => {
  const result = await directory.list(req.query, res.locals.identity.user.role === "ADMIN");
  res.json({ success: true, message: "Hospitals retrieved successfully", ...result });
};
hospitalRoutes.get("/", list);
hospitalRoutes.get("/:id", get);
hospitalRoutes.patch("/:id", admin, edit);
hospitalRoutes.delete("/:id", admin, remove);
