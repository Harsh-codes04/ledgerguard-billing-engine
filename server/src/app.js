import cors from "cors";
import cookieParser from "cookie-parser";
import express from "express";
import helmet from "helmet";
import morgan from "morgan";
import { randomUUID } from "node:crypto";
import authRoutes from "./routes/authRoutes.js";
import analyticsRoutes from "./routes/analytics.js";
import auditRoutes from "./routes/audit.js";
import customerRoutes from "./routes/customers.js";
import healthRoutes from "./routes/healthRoutes.js";
import invoiceRoutes from "./routes/invoices.js";
import ledgerRoutes from "./routes/ledger.js";
import planRoutes from "./routes/plans.js";
import subscriptionRoutes from "./routes/subscriptions.js";
import usageRoutes from "./routes/usage.js";
import webhookRoutes from "./routes/webhooks.js";

const app = express();
const clientOrigins = (process.env.CLIENT_URL || "http://localhost:5173")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

app.disable("x-powered-by");
app.use(helmet());
app.use(cors({ origin: clientOrigins, credentials: true }));
app.use((req, res, next) => {
  req.requestId = randomUUID();
  res.setHeader("X-Request-ID", req.requestId);
  next();
});
morgan.token("request-id", (req) => req.requestId);
app.use(morgan(":request-id :method :url :status :response-time ms"));
app.use(cookieParser());
app.use(express.json({
  limit: "20kb",
  verify: (req, _res, buf) => {
    req.rawBody = buf.toString("utf8");
  },
}));

app.get("/favicon.ico", (_req, res) => res.status(204).end());

app.use("/api/health", healthRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/customers", customerRoutes);
app.use("/api/plans", planRoutes);
app.use("/api/subscriptions", subscriptionRoutes);
app.use("/api/usage", usageRoutes);
app.use("/api/invoices", invoiceRoutes);
app.use("/api/ledger", ledgerRoutes);
app.use("/api/analytics", analyticsRoutes);
app.use("/api/audit", auditRoutes);
app.use("/api/webhooks", webhookRoutes);

app.use((req, res) => {
  res.status(404).json({ message: `No route found for ${req.method} ${req.path}.` });
});

app.use((error, req, res, _next) => {
  console.error(`[${req.requestId || "no-request-id"}]`, error);
  if (error?.code === 11000) {
    return res.status(409).json({ message: "A record with these details is already in use." });
  }
  if (error?.name === "ValidationError" || error?.name === "CastError") {
    return res.status(400).json({ message: "Some submitted information is invalid." });
  }
  const status = Number(error.status || error.statusCode) || 500;
  return res.status(status).json({
    message: status >= 500 ? "Something went wrong. Please try again." : error.message,
    ...(status >= 500 ? { requestId: req.requestId } : {}),
  });
});

export default app;
