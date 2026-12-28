import { paymentRoutes, adminPayments } from "../modules/payment/payment.route.js";
import { tripRoutes } from "../modules/trip/trip.route.js";
import { dispatchRoutes } from "../modules/dispatch/dispatch.route.js";
import { emergencyRoutes } from "../modules/emergency/emergency.route.js";
import { hospitalRoutes } from "../modules/hospital/hospital.route.js";
import { driverRoutes } from "../modules/driver/driver.route.js";
import { ambulanceRoutes } from "../modules/ambulance/ambulance.route.js";
import { adminRoutes } from "../modules/admin/admin.route.js";
import { sessionRoutes, userRoutes } from "../modules/auth/session.routes.js";
import { AuthRoutes } from "../modules/auth/auth.route.js";
import { Router } from "express";
import { HealthRoutes } from "../modules/health/health.route.js";

const router = Router();

router.use("/health", HealthRoutes);
router.use("/auth", AuthRoutes);
router.use("/auth", sessionRoutes);
router.use("/users", userRoutes);
router.use("/payments", paymentRoutes);
router.use("/admin/payments", adminPayments);
router.use("/admin", adminRoutes);
router.use("/ambulances", ambulanceRoutes);
router.use("/drivers", driverRoutes);
router.use("/hospitals", hospitalRoutes);
router.use("/emergencies", emergencyRoutes);
router.use("/dispatches", dispatchRoutes);
router.use("/trips", tripRoutes);

export default router;
