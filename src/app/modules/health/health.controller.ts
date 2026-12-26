import type { Request, Response } from "express";

const getHealth = (_req: Request, res: Response): void => {
  res.status(200).json({
    success: true,
    message: "MedRelay API is running successfully",
    data: {
      service: "medrelay-backend",
      status: "healthy",
      uptime: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    },
  });
};

export const HealthController = {
  getHealth,
};
