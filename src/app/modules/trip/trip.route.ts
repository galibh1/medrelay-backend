import { Router } from "express";
import { requireAuth, type ProtectedHandler } from "../auth/session.routes.js";
import { requireRole } from "../../middleware/requireRole.js";
import * as service from "./trip.service.js";
export const tripRoutes: Router = Router();
tripRoutes.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
}, requireAuth);
const list: ProtectedHandler = async (req, res) => {
  const result = await service.list(res.locals.identity, req.query);
  res.json({ success: true, message: "Trips retrieved", ...result });
};
tripRoutes.get("/", list);
for (const history of [false, true]) {
  const read: ProtectedHandler = async (req, res) => {
    const row = await service.read(res.locals.identity, req.params.id);
    res.json({
      success: true,
      message: history ? "Trip history retrieved" : "Trip retrieved",
      data: history ? row.history : row,
    });
  };
  tripRoutes.get(history ? "/:id/history" : "/:id", read);
}
for (const action of ["status", "hospital"] as const) {
  const edit: ProtectedHandler = async (req, res) => {
    const data = await service.change(res.locals.identity.userId, req.params.id, action, req.body);
    res.json({
      success: true,
      message: action === "hospital" ? "Hospital selected" : "Trip status updated",
      data,
    });
  };
  tripRoutes.patch("/:id/" + action, requireRole("DRIVER"), edit);
}
