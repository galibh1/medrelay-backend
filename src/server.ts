import app from "./app.js";

const PORT = Number(process.env.PORT ?? 8000);

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error("Invalid server port");
}

const server = app.listen(PORT);

server.once("listening", () => {
  console.log("========================================");
  console.log("MedRelay API started successfully");
  console.log(`Server: http://localhost:${PORT}`);
  console.log(`Health: http://localhost:${PORT}/api/v1/health`);
  console.log("========================================");
});

server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") {
    console.error(`Port ${PORT} is already in use.`);
  } else {
    console.error("Server failed to start:", error.message);
  }

  process.exitCode = 1;
});
