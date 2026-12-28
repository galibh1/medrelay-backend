import { createHash, createHmac, randomBytes } from "node:crypto";
import { Router } from "express";
import { OAuth2Client, CodeChallengeMethod } from "google-auth-library";
import { z } from "zod";
import { AppError } from "../../errors/AppError.js";
import { env } from "../../config/env.js";
import { googleLogin } from "./session.service.js";

export const googleRoutes = Router();

const secure = env.NODE_ENV === "production";

const cookie = secure ? "__Host-mrGoogle" : "mrGoogle";

const options = {
  httpOnly: true,
  secure,
  sameSite: "lax" as const,
  path: "/",
};

const lifetime = 600000;

const invalid = () => new AppError(400, "Google sign-in failed. Start again.");

// Validate Google OAuth configuration.
function config() {
  const {
    GOOGLE_CLIENT_ID: id,
    GOOGLE_CLIENT_SECRET: secret,
    GOOGLE_CALLBACK_URL: url,
  } = process.env;

  const expected =
    (secure ? "https://medrelay-backend.vercel.app" : "http://localhost:8000") +
    "/api/v1/auth/google/callback";

  if (!id?.endsWith(".apps.googleusercontent.com") || !secret || url !== expected) {
    throw new Error("Google OAuth configuration unavailable");
  }

  return {
    id,
    client: new OAuth2Client(id, secret, url),
  };
}

// Bind the browser and Google ID token to the PKCE verifier.
function proof(value: string, label: string) {
  return createHmac("sha256", env.JWT_ACCESS_SECRET)
    .update("google:" + label + ":" + value)
    .digest("base64url");
}

// Prevent caching of authentication responses.
googleRoutes.use((_req, res, next) => {
  res.set({
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });

  next();
});

// Start Google OAuth authentication.
googleRoutes.get("/", (_req, res) => {
  const { client } = config();

  const verifier = randomBytes(32).toString("base64url");

  const value = Date.now() + "." + verifier;

  const url = client.generateAuthUrl({
    // Request Google account selection on every login.
    prompt: "select_account",

    scope: ["openid", "email", "profile"],

    state: proof(value, "state"),

    nonce: proof(value, "nonce"),

    code_challenge_method: CodeChallengeMethod.S256,

    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });

  res
    .cookie(cookie, value, {
      ...options,
      maxAge: lifetime,
    })
    .redirect(url);
});

// Handle the Google OAuth callback.
googleRoutes.get("/callback", async (req, res) => {
  const raw = req.headers.cookie
    ?.split(/;\s*/)
    .find((s) => s.startsWith(cookie + "="))
    ?.slice(cookie.length + 1);

  // Validate the OAuth cookie and state.
  if (!raw || !/^\d{13}\.[\w-]{43}$/.test(raw) || req.query.state !== proof(raw, "state")) {
    throw invalid();
  }

  // Clear the temporary OAuth cookie.
  res.clearCookie(cookie, options);

  const age = Date.now() - Number(raw.slice(0, 13));

  const code = req.query.code;

  // Reject expired, cancelled or malformed authorization requests.
  if (
    age < 0 ||
    age > lifetime ||
    req.query.error !== undefined ||
    typeof code !== "string" ||
    !code.trim() ||
    code.length > 4096
  ) {
    throw invalid();
  }

  const { client, id } = config();

  let claims;

  try {
    // Exchange the authorization code using PKCE.
    const { tokens } = await client.getToken({
      code,
      codeVerifier: raw.slice(14),
    });

    if (!tokens.id_token) {
      throw invalid();
    }

    // Verify Google's signed ID token.
    const ticket = await client.verifyIdToken({
      idToken: tokens.id_token,
      audience: id,
    });

    // Validate identity claims and prevent nonce replay.
    claims = z
      .object({
        sub: z.string().min(1).max(255),
        email: z.email().max(254),
        email_verified: z.literal(true),
        nonce: z.literal(proof(raw, "nonce")),
        name: z.string().optional(),
      })
      .parse(ticket.getPayload());
  } catch {
    throw invalid();
  }

  // Authenticate an existing Google patient or register a new patient.
  const data = await googleLogin(
    claims.sub,
    claims.email.toLowerCase(),
    Array.from(claims.name?.trim() || "Patient")
      .slice(0, 100)
      .join(""),
  );

  res.json({
    success: true,
    message: "Google login successful",
    data,
  });
});
