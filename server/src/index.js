import "dotenv/config";
import mongoose from "mongoose";
import { connectDB } from "./config/db.js";
import { validateJwtKeyPair } from "./config/jwtKeys.js";
import { closeAllTenantConnections } from "./config/tenantConnectionManager.js";
import { closeRedisClient } from "./config/redis.js";
import app from "./app.js";

const port = Number(process.env.PORT || 5000);

validateJwtKeyPair();

const server = app.listen(port, () => {
  console.log(`LedgerGuard API listening on port ${port}`);
});

void connectDB();

async function handleShutdown(signal) {
  console.log(`\nReceived ${signal}. Gracefully closing connections…`);
  server.close(async () => {
    try {
      await closeAllTenantConnections();
      console.log("All tenant database connections closed.");
      await closeRedisClient();
      console.log("Redis connection closed.");
      await mongoose.disconnect();
      console.log("Central database connection closed.");
      process.exit(0);
    } catch (err) {
      console.error("Error during shutdown:", err.message);
      process.exit(1);
    }
  });
}

process.on("SIGINT", () => handleShutdown("SIGINT"));
process.on("SIGTERM", () => handleShutdown("SIGTERM"));

export default app;
