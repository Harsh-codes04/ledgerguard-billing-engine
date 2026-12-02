import { createHash, createPublicKey, verify } from "node:crypto";
import SigningKey from "../models/SigningKey.js";

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const NONCE_TTL_MS = 10 * 60 * 1000;
const seenNonces = new Map();

function pruneNonces(now) {
  if (seenNonces.size < 500) return;
  for (const [key, expiresAt] of seenNonces.entries()) {
    if (expiresAt <= now) seenNonces.delete(key);
  }
}

export function buildCanonicalRequestString({ method, path, timestamp, nonce, rawBody = "" }) {
  const bodyHash = createHash("sha256").update(rawBody || "").digest("hex");
  return `${method.toUpperCase()}:${path}:${timestamp}:${nonce}:${bodyHash}`;
}

export function verifyRsaPayloadSignature({
  method,
  path,
  timestamp,
  nonce,
  rawBody,
  signatureBase64,
  publicKeyPem,
  now = Date.now(),
}) {
  const parsedTime = Number(timestamp);
  if (!Number.isFinite(parsedTime) || Math.abs(now - parsedTime) > MAX_CLOCK_SKEW_MS) {
    return { ok: false, reason: "Request payload signature timestamp expired or invalid." };
  }
  if (typeof nonce !== "string" || !/^[A-Za-z0-9._:-]{16,128}$/.test(nonce)) {
    return { ok: false, reason: "Invalid request payload signature nonce." };
  }
  if (typeof signatureBase64 !== "string" || !signatureBase64.trim()) {
    return { ok: false, reason: "Missing request payload RSA signature." };
  }

  const canonical = buildCanonicalRequestString({ method, path, timestamp, nonce, rawBody });
  let publicKey;
  try {
    publicKey = createPublicKey(publicKeyPem);
  } catch {
    return { ok: false, reason: "Registered client public key is invalid." };
  }

  const isValid = verify(
    "sha256",
    Buffer.from(canonical, "utf8"),
    publicKey,
    Buffer.from(signatureBase64, "base64")
  );
  if (!isValid) {
    return { ok: false, reason: "Request payload RSA signature verification failed." };
  }
  return { ok: true };
}

export function clearSeenNonces() {
  seenNonces.clear();
}

export async function verifyPayloadSignatureMiddleware(req, res, next) {
  req.payloadSignatureVerified = false;
  const method = req.method.toUpperCase();
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    return next();
  }

  const signature = req.get("X-Payload-Signature");
  const timestamp = req.get("X-Payload-Timestamp");
  const nonce = req.get("X-Payload-Nonce");
  const keyId = req.get("X-Payload-Key-Id");
  const hasAnyHeader = Boolean(signature || timestamp || nonce || keyId);

  if (!hasAnyHeader) {
    if (process.env.REQUIRE_PAYLOAD_SIGNATURE === "true") {
      return res.status(401).json({ message: "RSA request-payload signature headers are required." });
    }
    return next();
  }

  if (!signature || !timestamp || !nonce || !keyId) {
    return res.status(401).json({ message: "Incomplete RSA request-payload signature headers." });
  }
  if (!req.user?.userId || !req.user?.tenantId) {
    return res.status(401).json({ message: "Authenticated session required for signed requests." });
  }

  const keyRecord = await SigningKey.findOne({
    keyId: String(keyId).trim(),
    userId: req.user.userId,
    tenantId: req.user.tenantId,
    expiresAt: { $gt: new Date() },
  }).select("publicKeyPem");

  if (!keyRecord) {
    return res.status(401).json({ message: "Signing key is unknown or expired. Refresh your session." });
  }

  const now = Date.now();
  pruneNonces(now);
  const scopedNonce = `${req.user.tenantId}:${req.user.userId}:${nonce}`;
  const existingExpiry = seenNonces.get(scopedNonce);
  if (existingExpiry && existingExpiry > now) {
    return res.status(401).json({ message: "Replayed request payload nonce rejected." });
  }

  const requestPath = req.originalUrl.split("?")[0];
  const verification = verifyRsaPayloadSignature({
    method,
    path: requestPath,
    timestamp,
    nonce,
    rawBody: req.rawBody || "",
    signatureBase64: signature,
    publicKeyPem: keyRecord.publicKeyPem,
    now,
  });

  if (!verification.ok) {
    return res.status(401).json({ message: verification.reason });
  }

  seenNonces.set(scopedNonce, now + NONCE_TTL_MS);
  req.payloadSignatureVerified = true;
  return next();
}
