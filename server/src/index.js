import "dotenv/config";
import { createServer } from "node:http";
import { setServers } from "node:dns";
import mongoose from "mongoose";
import { connectDB } from "./config/db.js";
import { validateJwtKeyPair } from "./config/jwtKeys.js";
import { closeAllTenantConnections } from "./config/tenantConnectionManager.js";
import { closeRedisClient } from "./config/redis.js";
import { closeSocketServer, initializeSocketServer } from "./realtime/socketServer.js";
import app from "./app.js";

const port = Number(process.env.PORT || 5000);
const dnsServers = (process.env.LEDGERGUARD_DNS_SERVERS || "")
  .split(",")
  .map((server) => server.trim())
  .filter(Boolean);

if (dnsServers.length) setServers(dnsServers);

validateJwtKeyPair();

const server = createServer(app);
initializeSocketServer(server);

server.listen(port, () => {
  console.log(`LedgerGuard API listening on port ${port}`);
});

void connectDB();

async function handleShutdown(signal) {
  console.log(`\nReceived ${signal}. Gracefully closing connections…`);
  try {
    await closeSocketServer();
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
}

process.on("SIGINT", () => handleShutdown("SIGINT"));
process.on("SIGTERM", () => handleShutdown("SIGTERM"));

export default app;
