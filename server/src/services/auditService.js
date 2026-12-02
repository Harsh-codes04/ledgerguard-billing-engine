import { createHash } from "node:crypto";

function sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = sortKeysDeep(value[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalPayloadHash(payload = {}) {
  const serialized = JSON.stringify(sortKeysDeep(payload ?? {})) || "{}";
  return createHash("sha256").update(serialized).digest("hex");
}

export function computeAuditEntryHash({
  tenantId,
  sequence,
  prevHash,
  actorId,
  action,
  resource,
  resourceId = "",
  payloadHash,
  recordedAtIso,
}) {
  const canonical = [
    String(tenantId),
    String(sequence),
    String(prevHash),
    String(actorId),
    String(action),
    String(resource),
    String(resourceId),
    String(payloadHash),
    String(recordedAtIso),
  ].join("|");
  return createHash("sha256").update(canonical).digest("hex");
}

export async function recordAuditEvent({
  AuditEvent,
  req,
  action,
  resource,
  resourceId = "",
  payload = {},
}) {
  if (!AuditEvent || !req?.tenantId || !req?.user) return null;

  const tenantId = req.tenantId;
  const actorId = String(req.user.userId);
  const actorEmail = String(req.user.email || "");
  const actorRole = String(req.user.role || "");
  const payloadHash = canonicalPayloadHash(payload);
  const payloadSignatureVerified = Boolean(req.payloadSignatureVerified);
  const requestId = String(req.requestId || "");

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const latest = await AuditEvent.findOne({ tenantId })
      .sort({ sequence: -1 })
      .select("sequence entryHash")
      .lean();
    const sequence = (latest?.sequence || 0) + 1;
    const prevHash = latest?.entryHash || "GENESIS";
    const recordedAt = new Date();
    const entryHash = computeAuditEntryHash({
      tenantId,
      sequence,
      prevHash,
      actorId,
      action,
      resource,
      resourceId: String(resourceId || ""),
      payloadHash,
      recordedAtIso: recordedAt.toISOString(),
    });

    try {
      return await AuditEvent.create({
        tenantId,
        sequence,
        prevHash,
        entryHash,
        actorId,
        actorEmail,
        actorRole,
        action,
        resource,
        resourceId: String(resourceId || ""),
        payloadHash,
        payloadSignatureVerified,
        requestId,
        recordedAt,
      });
    } catch (error) {
      if (error?.code === 11000 && attempt < 2) continue;
      throw error;
    }
  }
  return null;
}

export function verifyAuditChain(events = []) {
  const ordered = [...events].sort((left, right) => left.sequence - right.sequence);
  let expectedPrevHash = "GENESIS";

  for (let index = 0; index < ordered.length; index += 1) {
    const event = ordered[index];
    const expectedSequence = index + 1;
    if (event.sequence !== expectedSequence) {
      return {
        valid: false,
        totalChecked: index,
        brokenAtSequence: event.sequence,
        reason: `Expected sequence ${expectedSequence} but found ${event.sequence}.`,
        latestHash: expectedPrevHash,
      };
    }
    if (event.prevHash !== expectedPrevHash) {
      return {
        valid: false,
        totalChecked: index,
        brokenAtSequence: event.sequence,
        reason: `Previous hash mismatch at sequence ${event.sequence}.`,
        latestHash: expectedPrevHash,
      };
    }
    const recomputed = computeAuditEntryHash({
      tenantId: event.tenantId,
      sequence: event.sequence,
      prevHash: event.prevHash,
      actorId: event.actorId,
      action: event.action,
      resource: event.resource,
      resourceId: event.resourceId || "",
      payloadHash: event.payloadHash,
      recordedAtIso: new Date(event.recordedAt).toISOString(),
    });
    if (recomputed !== event.entryHash) {
      return {
        valid: false,
        totalChecked: index,
        brokenAtSequence: event.sequence,
        reason: `Entry hash mismatch at sequence ${event.sequence}.`,
        latestHash: expectedPrevHash,
      };
    }
    expectedPrevHash = event.entryHash;
  }

  return {
    valid: true,
    totalChecked: ordered.length,
    brokenAtSequence: null,
    reason: null,
    latestHash: expectedPrevHash,
  };
}
