import type { Prisma } from "../../../generated/prisma/client.js";

// Only attribute an actor after authentication. A public request, email code
// or rejected credential identifies a target, not a signed-in actor.
type AuthEvent =
  | "PATIENT_REGISTERED"
  | "EMAIL_VERIFIED"
  | "VERIFICATION_EMAIL_REISSUED"
  | "LOGIN_SUCCESS"
  | "GOOGLE_LOGIN_SUCCESS"
  | "LOGOUT"
  | "PASSWORD_CHANGED"
  | "PASSWORD_RESET_REQUESTED"
  | "PASSWORD_RESET_COMPLETED"
  | "REFRESH_TOKEN_REUSE_DETECTED";

const authenticated = new Set<AuthEvent>([
  "LOGIN_SUCCESS",
  "GOOGLE_LOGIN_SUCCESS",
  "LOGOUT",
  "PASSWORD_CHANGED",
]);

export async function auditAuth(tx: Prisma.TransactionClient, action: AuthEvent, userId: string) {
  await tx.auditLog.create({
    data: {
      action,
      actorId: authenticated.has(action) ? userId : null,
      entityType: "User",
      entityId: userId,
    },
    select: { id: true },
  });
}
