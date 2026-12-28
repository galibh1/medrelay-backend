import type { ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { AppError } from "../errors/AppError.js";
import type { ErrorDetail } from "../errors/AppError.js";
import { env } from "../config/env.js";

export const globalErrorHandler: ErrorRequestHandler = (error: unknown, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  let statusCode = 500;
  let message = "Internal server error";
  let errors: ErrorDetail[] = [
    {
      path: "server",
      message: "An unexpected error occurred",
    },
  ];

  if (error instanceof ZodError) {
    statusCode = 400;
    message = "Validation failed";

    errors = error.issues.map((issue) => ({
      path: issue.path.map(String).join(".") || "request",
      message: issue.message,
    }));
  } else if (
    error instanceof AppError &&
    Number.isInteger(error.statusCode) &&
    error.statusCode >= 400 &&
    error.statusCode < 500
  ) {
    statusCode = error.statusCode;
    message = error.message;

    errors = error.errors.length ? error.errors : [{ path: "request", message: error.message }];
  } else if (error instanceof Error && "type" in error) {
    switch (error.type) {
      case "entity.parse.failed":
        statusCode = 400;
        message = "Invalid JSON body";
        errors = [
          {
            path: "body",
            message: "Request body contains malformed JSON",
          },
        ];
        break;

      case "entity.too.large":
      case "parameters.too.many":
        statusCode = 413;
        message = "Request body too large";
        errors = [
          {
            path: "body",
            message: "Request exceeds the permitted size",
          },
        ];
        break;

      case "encoding.unsupported":
      case "charset.unsupported":
        statusCode = 415;
        message = "Unsupported request encoding";
        errors = [
          {
            path: "body",
            message: "Use a supported content encoding and charset",
          },
        ];
        break;

      case "request.aborted":
      case "request.size.invalid":
        statusCode = 400;
        message = "Invalid request body";
        errors = [
          {
            path: "body",
            message: "The request body could not be processed",
          },
        ];
        break;
    }
  }

  if (statusCode >= 500) {
    // Development-only Prisma diagnostics.
    if (
      env.NODE_ENV === "development" &&
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "string" &&
      /^P\d{4}$/.test(error.code)
    ) {
      console.error("DATABASE DIAGNOSTIC", {
        name: error.name,
        code: error.code,
      });
    }

    console.error("Unhandled server error", {
      method: req.method,
      errorType: error instanceof Error ? error.name : "UnknownError",
      environment: env.NODE_ENV,
    });
  }

  res.status(statusCode).json({
    success: false,
    message,
    errors,
  });
};
