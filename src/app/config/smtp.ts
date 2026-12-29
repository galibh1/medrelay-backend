import { z } from "zod";

const smtpSchema = z.object({
  SMTP_HOST: z.literal("smtp.gmail.com"),
  SMTP_PORT: z.coerce
    .number()
    .int()
    .refine((port) => port === 465),
  SMTP_USER: z.email(),
  SMTP_PASS: z.string().regex(/^[A-Za-z]{16}$/),
  SMTP_FROM_NAME: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[^\r\n]+$/),
});

export function readSmtp(source: NodeJS.ProcessEnv) {
  const result = smtpSchema.safeParse(source);
  if (!result.success) {
    const names = result.error.issues.map((issue) => issue.path[0]).join(", ");
    throw new Error("Invalid SMTP settings: " + names);
  }
  return result.data;
}
