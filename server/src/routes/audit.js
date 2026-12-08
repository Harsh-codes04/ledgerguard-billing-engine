import { Router } from "express";
import { authMiddleware } from "../middleware/authMiddleware.js";
import { tenantDbMiddleware } from "../middleware/tenantDbMiddleware.js";
import { verifyAuditChain } from "../services/auditService.js";

const router = Router();
router.use(authMiddleware);
router.use(tenantDbMiddleware);

const ALLOWED_RESOURCES = new Set([
  "customers",
  "plans",
  "subscriptions",
  "usage",
  "invoices",
  "payments",
  "webhooks",
  "team",
  "workspace",
]);

const DEFAULT_AUDIT_LIMIT = 50;
const MAX_AUDIT_LIMIT = 100;

/**
 * Parse and bound the page size for tenant audit log queries.
 */
export function parseAuditLimit(rawLimit) {
  if (rawLimit === undefined || rawLimit === null || rawLimit === "") {
    return DEFAULT_AUDIT_LIMIT;
  }
  const parsed = Number(rawLimit);
  if (!Number.isInteger(parsed) || parsed < 1) {
    const error = new Error("Audit limit must be a positive whole number.");
    error.statusCode = 400;
    throw error;
  }
  return Math.min(MAX_AUDIT_LIMIT, parsed);
}

/**
 * Build a tenant-scoped MongoDB filter for audit events with resource, payload-auth, and cursor options.
 */
export function buildAuditFilter({ tenantId, resource, payloadAuth, beforeSequence } = {}) {
  const filter = { tenantId };
  if (resource && resource !== "all") {
    const cleanResource = String(resource).trim().toLowerCase();
    if (!ALLOWED_RESOURCES.has(cleanResource)) {
      const error = new Error("Unsupported audit resource filter.");
      error.statusCode = 400;
      throw error;
    }
    filter.resource = cleanResource;
  }

  if (payloadAuth !== undefined && payloadAuth !== null && payloadAuth !== "" && payloadAuth !== "all") {
    const cleanAuth = String(payloadAuth).trim().toLowerCase();
    if (cleanAuth === "rsa") {
      filter.payloadSignatureVerified = true;
    } else if (cleanAuth === "jwt") {
      filter.payloadSignatureVerified = false;
    } else if (cleanAuth !== "all") {
      const error = new Error("Unsupported payload authentication filter.");
      error.statusCode = 400;
      throw error;
    }
  }

  if (beforeSequence !== undefined && beforeSequence !== null && beforeSequence !== "") {
    const cursorSeq = Number(beforeSequence);
    if (!Number.isSafeInteger(cursorSeq) || cursorSeq < 1) {
      const error = new Error("Audit cursor beforeSequence must be a positive whole number.");
      error.statusCode = 400;
      throw error;
    }
    filter.sequence = { $lt: cursorSeq };
  }

  return filter;
}

router.get("/", async (req, res) => {
  const { AuditEvent } = req.models;
  let filter;
  let limit;
  try {
    filter = buildAuditFilter({
      tenantId: req.tenantId,
      resource: req.query.resource,
      payloadAuth: req.query.payloadAuth,
      beforeSequence: req.query.beforeSequence,
    });
    limit = parseAuditLimit(req.query.limit);
  } catch (error) {
    return res.status(error.statusCode || 400).json({ message: error.message });
  }

  const rows = await AuditEvent.find(filter)
    .sort({ sequence: -1 })
    .limit(limit + 1);
  const hasMore = rows.length > limit;
  const events = hasMore ? rows.slice(0, limit) : rows;
  const nextBeforeSequence = hasMore && events.length ? events.at(-1).sequence : null;

  return res.json({ events, limit, hasMore, nextBeforeSequence });
});

router.get("/verify", async (req, res) => {
  const { AuditEvent } = req.models;
  const events = await AuditEvent.find({ tenantId: req.tenantId })
    .sort({ sequence: 1 })
    .lean();
  const verification = verifyAuditChain(events);
  return res.json(verification);
});

export default router;
