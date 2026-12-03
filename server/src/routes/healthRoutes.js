import { Router } from "express";
import mongoose from "mongoose";
import { getTenantConnectionPoolStats } from "../config/tenantConnectionManager.js";

const router = Router();

router.get("/", (_req, res) => {
  const poolStats = getTenantConnectionPoolStats();
  const controlDbConnected = mongoose.connection.readyState === 1;
  return res.json({
    status: controlDbConnected ? "ok" : "degraded",
    service: "LedgerGuard Multi-Workspace Billing Engine",
    dbConnected: controlDbConnected,
    controlDbConnected,
    redisConfigured: Boolean(process.env.REDIS_URL),
    payloadSignatureRequired: process.env.REQUIRE_PAYLOAD_SIGNATURE === "true",
    tenantConnectionPool: {
      activeConnections: poolStats.activeConnections,
      busyConnections: poolStats.busyConnections,
      totalTracked: poolStats.totalTracked,
      maximumConnections: poolStats.maximumConnections,
    },
    timestamp: new Date().toISOString(),
  });
});

export default router;
