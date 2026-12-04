import "dotenv/config";
import { createServer } from "node:http";
import mongoose from "mongoose";
import app from "./app.js";
import { initializeRealtime } from "./realtime.js";

const port = Number(process.env.PORT) || 3000;
const mongoUri = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/pulseworks";
const allowedOrigins = (process.env.CORS_ORIGINS || "http://localhost:5173")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
if (!process.env.JWT_SECRET || Buffer.byteLength(process.env.JWT_SECRET) < 32) {
  console.error("JWT_SECRET must be configured with at least 32 characters.");
  process.exitCode = 1;
} else try {
  await mongoose.connect(mongoUri);
  const server = createServer(app);
  initializeRealtime(server, allowedOrigins);
  server.listen(port, () => {
    console.log(`PulseWorks API listening on port ${port}`);
  });

  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      server.close(async () => {
        await mongoose.disconnect();
        process.exit(0);
      });
    });
  }
} catch (error) {
  console.error("Failed to start PulseWorks API:", error);
  process.exitCode = 1;
}
