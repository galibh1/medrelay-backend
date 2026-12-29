import { recoveryRoutes } from "./recovery.route.js";
import { resendVerificationRoutes } from "./resendVerification.route.js";
import { googleRoutes } from "./google.route.js";
import { Router } from "express";
import { AuthController } from "./auth.controller.js";

const router = Router();

router.use("/google", googleRoutes);

router.post("/register", AuthController.register);

router.post("/verify-email", AuthController.verifyEmail);

router.use(resendVerificationRoutes);
router.use(recoveryRoutes);

export const AuthRoutes = router;
