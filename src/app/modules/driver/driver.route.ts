import { Router } from "express";
import { requireAuth, type ProtectedHandler } from "../auth/session.routes.js";
import { requireRole } from "../../middleware/requireRole.js";
import * as drivers from "./driver.service.js";

export const driverRoutes: Router = Router();
const admin = requireRole("ADMIN");
const driver = requireRole("DRIVER");
driverRoutes.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
}, requireAuth);
const create: ProtectedHandler = async (req, res) => {
  const data = await drivers.create(res.locals.identity.userId, req.body);
  res.status(201).json({ success: true, message: "Driver created", data });
};
const change =
  (kind: "availability" | "location"): ProtectedHandler =>
  async (req, res) => {
    const data = await drivers.modify(res.locals.identity.userId, req.body, kind);
    res.json({ success: true, message: "Driver " + kind + " updated", data });
  };
const assignments: ProtectedHandler = async (req, res) => {
  const result = await drivers.assignments(res.locals.identity.userId, req.query);
  res.json({ success: true, message: "Assignments retrieved", ...result });
};
const detail: ProtectedHandler = async (req, res) => {
  const { user, userId } = res.locals.identity;
  const data = await drivers.detail(req.params.id, user.role === "DRIVER" ? userId : undefined);
  res.json({ success: true, message: "Driver retrieved", data });
};
driverRoutes.post("/", admin, create);
driverRoutes.get("/", admin, async (req, res) => {
  const result = await drivers.list(req.query);
  res.json({ success: true, message: "Drivers retrieved", ...result });
});
driverRoutes.patch("/me/location", driver, change("location"));
driverRoutes.patch("/me/availability", driver, change("availability"));
driverRoutes.get("/me/assignments", driver, assignments);
driverRoutes.get("/:id", requireRole("ADMIN", "DRIVER"), detail);
