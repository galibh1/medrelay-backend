import { webhook } from "./app/modules/payment/payment.route.js";
import express from "express";
import type { Application } from "express";
import cors from "cors";
import helmetImport from "helmet";
import type { RequestHandler } from "express";

import { env } from "./app/config/env.js";
import { authGuard } from "./app/middleware/authGuard.js";
import { sharedAuthGuard } from "./app/middleware/sharedAuthGuard.js";
import { globalRateLimiter, onVercel } from "./app/middleware/rateLimiter.js";
import router from "./app/routes/index.js";
import { notFound } from "./app/middleware/notFound.js";
import { globalErrorHandler } from "./app/middleware/globalErrorHandler.js";

type HelmetFactory = () => RequestHandler;

function resolveHelmet(value: HelmetFactory | { default: HelmetFactory }): HelmetFactory {
  return typeof value === "function" ? value : value.default;
}

const helmet = resolveHelmet(helmetImport);

const app: Application = express();

app.disable("x-powered-by");

if (onVercel) app.set("trust proxy", 1);

app.use(helmet());
app.use("/api/v1", authGuard);

app.use(
  cors({
    origin: [env.CLIENT_URL],
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }),
);

// Root API welcome endpoint
app.get("/", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "Welcome to MedRelay API",
    description: "Ambulance Emergency Management System",
    version: "1.0.0",
    status: "Running",
    healthCheck: "/api/v1/health",
    timestamp: new Date().toISOString(),
  });
});

// Stripe webhook
app.post(
  "/api/v1/payments/webhook",
  express.raw({ type: "application/json", limit: "256kb" }),
  webhook,
);

app.use("/api/v1", globalRateLimiter);

app.use(express.json({ limit: "100kb" }));

app.use(
  express.urlencoded({
    extended: false,
    limit: "100kb",
  }),
);

if (env.NODE_ENV === "production" || process.env.SHARED_AUTH_LIMITS === "1") {
  app.use("/api/v1", sharedAuthGuard);
}

// API routes
app.use("/api/v1", router);

// Error handling
app.use(notFound);
app.use(globalErrorHandler);

export default app;
