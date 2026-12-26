import express from "express";
import type { Application } from "express";
import router from "./app/routes/index.js";

const app: Application = express();

app.disable("x-powered-by");

app.use(express.json({ limit: "100kb" }));

app.use("/api/v1", router);

export default app;
