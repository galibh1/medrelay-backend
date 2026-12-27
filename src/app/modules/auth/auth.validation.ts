import { z } from "zod";

export const registerSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(2, "Name must contain at least 2 characters")
    .max(100, "Name cannot exceed 100 characters"),

  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254, "Email is too long")
    .pipe(z.email("Invalid email address")),

  password: z
    .string()
    .min(12, "Password must contain at least 12 characters")
    .max(72, "Password is too long")
    .refine((value) => Buffer.byteLength(value, "utf8") <= 72, "Password cannot exceed 72 bytes"),

  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9]{10,15}$/, "Invalid phone number")
    .optional(),
});

export type RegisterInput = z.infer<typeof registerSchema>;
