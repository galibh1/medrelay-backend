import { Router } from "express";
import { requireAuth, type ProtectedHandler } from "../auth/session.routes.js";
import { requireRole } from "../../middleware/requireRole.js";
import * as service from "./dispatch.service.js";

export const dispatchRoutes: Router = Router();
dispatchRoutes.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
}, requireAuth);
const create: ProtectedHandler = async (req, res) => {
  const data = await service.assign(res.locals.identity.userId, req.body);
  res.status(201).json({ success: true, message: "Dispatch created", data });
};
const get: ProtectedHandler = async (req, res) => {
  const { user, userId } = res.locals.identity;
  const data = await service.detail(req.params.id, user.role === "ADMIN" ? undefined : userId);
  res.json({ success: true, message: "Dispatch retrieved", data });
};
dispatchRoutes.post("/", requireRole("ADMIN"), create);
dispatchRoutes.get("/:id", requireRole("ADMIN", "DRIVER"), get);
for (const action of ["accept", "reject", "withdraw"] as const) {
  const handle: ProtectedHandler = async (req, res) => {
    const data = await service.respond(res.locals.identity.userId, req.params.id, action, req.body);
    res.json({ success: true, message: "Dispatch updated", data });
  };
  dispatchRoutes.patch(
    "/:id/" + action,
    requireRole(action === "withdraw" ? "ADMIN" : "DRIVER"),
    handle,
  );
}
