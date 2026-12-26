import app from "./app.js";
import { env } from "./app/config/env.js";

const server = app.listen(env.PORT);

server.once("listening", () => {
  console.log("========================================");
  console.log("MedRelay API started successfully");
  console.log(`Environment: ${env.NODE_ENV}`);
  console.log(`Port: ${env.PORT}`);

  if (env.NODE_ENV === "development") {
    console.log(`Server: http://localhost:${env.PORT}`);
    console.log(`Health: http://localhost:${env.PORT}/api/v1/health`);
  }

  console.log("========================================");
});

server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") {
    console.error(`Port ${env.PORT} is already in use.`);
  } else {
    console.error("Server failed to start:", error.message);
  }

  process.exitCode = 1;
});
