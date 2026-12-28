import { googleRoutes } from "./google.route.js";
import { Router } from "express";
import { AuthController } from "./auth.controller.js";

const router = Router();

router.use("/google", googleRoutes);
router.post("/register", AuthController.register);

export const AuthRoutes = router;
