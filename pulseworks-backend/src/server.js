import "dotenv/config";
import mongoose from "mongoose";
import app from "./app.js";

const port = Number(process.env.PORT) || 3000;
const mongoUri = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/pulseworks";

try {
  await mongoose.connect(mongoUri);
  const server = app.listen(port, () => {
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
