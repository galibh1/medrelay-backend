import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { z } from "zod";

if (existsSync(".env")) {
  loadEnvFile(".env");
}

const envSchema = z.object({
  JWT_ACCESS_SECRET: z.string().regex(/^[a-f0-9]{64}$/),
  NODE_ENV: z.enum(["development", "production", "test"]),
  PORT: z.coerce.number().int().min(1).max(65535),
  CLIENT_URL: z.url().refine((value) => {
    const url = new URL(value);

    return ["http:", "https:"].includes(url.protocol) && url.origin === value;
  }, "CLIENT_URL must be an HTTP or HTTPS origin without a trailing slash"),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().max(2147483647),
  RATE_LIMIT_MAX: z.coerce.number().int().positive(),
});

const result = envSchema.safeParse(process.env);

if (!result.success) {
  console.error("Invalid environment configuration:");

  for (const issue of result.error.issues) {
    console.error(`- ${issue.path.join(".")}: ${issue.message}`);
  }

  throw new Error("Environment validation failed");
}

export const env = Object.freeze(result.data);
