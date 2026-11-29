import jwt from "jsonwebtoken";
import { Server } from "socket.io";
import { getJwtPublicKey, JWT_AUDIENCE, JWT_ISSUER } from "../config/jwtKeys.js";
import Tenant from "../models/Tenant.js";
import User from "../models/User.js";

let io;

function cookieValue(cookieHeader = "", name) {
  for (const item of cookieHeader.split(";")) {
    const separator = item.indexOf("=");
    if (separator < 0) continue;
    if (item.slice(0, separator).trim() !== name) continue;
    return decodeURIComponent(item.slice(separator + 1).trim());
  }
  return "";
}

export function initializeSocketServer(httpServer) {
  const origins = (process.env.CLIENT_URL || "http://localhost:5173")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  io = new Server(httpServer, {
    cors: { origin: origins, credentials: true },
    transports: ["websocket", "polling"],
  });

  io.use(async (socket, next) => {
    try {
      const origin = socket.handshake.headers.origin;
      if (origin && !origins.includes(origin)) {
        return next(new Error("This origin is not allowed to connect to workspace updates."));
      }
      const token = cookieValue(socket.handshake.headers.cookie, "token");
      if (!token) return next(new Error("Sign in to connect to workspace updates."));

      const claims = jwt.verify(token, getJwtPublicKey(), {
        algorithms: ["RS256"],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      });
      const user = await User.findOne({ _id: claims.userId, tenantId: claims.tenantId })
        .select("_id tenantId role");
      if (!user) return next(new Error("This account is no longer available."));

      const tenant = await Tenant.findOne({ _id: user.tenantId, isActive: true }).select("_id");
      if (!tenant) return next(new Error("This workspace is inactive."));

      socket.data.userId = String(user._id);
      socket.data.tenantId = String(user.tenantId);
      return next();
    } catch {
      return next(new Error("Your session is invalid or has expired."));
    }
  });

  io.on("connection", (socket) => {
    socket.join(`tenant:${socket.data.tenantId}`);
    socket.emit("realtime:ready", { connected: true });
    socket.on("workspace:ping", (acknowledge) => {
      if (typeof acknowledge === "function") acknowledge({ connected: true, at: new Date().toISOString() });
    });
  });

  return io;
}

export function publishWorkspaceUpdate(tenantId, { resource, action }) {
  if (!io || !tenantId) return;
  io.to(`tenant:${tenantId}`).emit("workspace:changed", {
    resource,
    action,
    occurredAt: new Date().toISOString(),
  });
}

export async function closeSocketServer() {
  if (!io) return;
  const activeServer = io;
  io = undefined;
  await new Promise((resolve) => activeServer.close(resolve));
}
