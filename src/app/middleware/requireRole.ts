import type { Role } from "../../generated/prisma/client.js";
import type { ProtectedHandler } from "../modules/auth/session.routes.js";
import { AppError } from "../errors/AppError.js";

export function requireRole(...roles: [Role, ...Role[]]): ProtectedHandler {
  return (_req, res, next) => {
    const user = res.locals.identity?.user;
    if (!user) throw new AppError(401, "Authentication required");
    if (!roles.includes(user.role)) throw new AppError(403, "Access denied");
    next();
  };
}
