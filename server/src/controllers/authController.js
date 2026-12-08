import { createPublicKey, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { getJwtPrivateKey, JWT_AUDIENCE, JWT_ISSUER } from "../config/jwtKeys.js";
import SigningKey from "../models/SigningKey.js";
import Tenant from "../models/Tenant.js";
import User from "../models/User.js";
import { publishWorkspaceUpdate } from "../realtime/socketServer.js";
import { recordAuditEvent } from "../services/auditService.js";

const ROLE_NAMES = new Set(["OrgAdmin", "BillingManager", "Auditor"]);
const PLAN_TIERS = new Set(["STARTER", "GROWTH", "ENTERPRISE"]);

function tokenExpiry() {
  return process.env.JWT_EXPIRES_IN || "7d";
}

function cookieOptions() {
  const isProduction = process.env.NODE_ENV === "production";
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? "none" : "lax",
    path: "/",
  };
}

function signAccessToken(user) {
  return jwt.sign(
    {
      userId: user._id.toString(),
      tenantId: user.tenantId.toString(),
      role: user.role,
      email: user.email,
    },
    getJwtPrivateKey(),
    {
      expiresIn: tokenExpiry(),
      algorithm: "RS256",
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    }
  );
}

function publicUser(user) {
  return {
    id: user._id.toString(),
    tenantId: user.tenantId.toString(),
    fullName: user.fullName,
    email: user.email,
    role: user.role,
  };
}

function publicTenant(tenant) {
  return {
    id: tenant._id.toString(),
    name: tenant.name,
    slug: tenant.slug,
    planTier: tenant.planTier,
    isActive: tenant.isActive,
    // A salt is public input for the browser KDF; it is not an encryption key.
    vaultSalt: tenant.vaultSalt,
  };
}

function makeSlug(name) {
  const base = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48) || "workspace";
  return `${base}-${randomBytes(4).toString("hex")}`;
}

async function createTenantAndAdmin(tenantData, adminData) {
  const session = await mongoose.startSession();
  try {
    let tenant;
    let admin;
    await session.withTransaction(async () => {
      [tenant] = await Tenant.create([tenantData], { session });
      [admin] = await User.create([{ ...adminData, tenantId: tenant._id }], { session });
    });
    return { tenant, admin };
  } finally {
    await session.endSession();
  }
}

function transactionUnsupported(error) {
  return error?.code === 20 || /Transaction numbers are only allowed on a replica set member or mongos/i.test(error?.message || "");
}

function validEmail(email) {
  return email.length <= 254 && /^\S+@\S+\.\S+$/.test(email);
}

function validPassword(password) {
  // bcrypt truncates inputs after 72 UTF-8 bytes, so reject longer passwords.
  return password.length >= 8 && Buffer.byteLength(password, "utf8") <= 72;
}

export async function registerTenant(req, res) {
  const fullName = String(req.body.fullName || "").trim();
  const tenantName = String(req.body.tenantName || "").trim();
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");

  if (!fullName || fullName.length > 120 || !tenantName || tenantName.length > 100) {
    return res.status(400).json({ message: "Enter your name and a workspace name within the allowed length." });
  }
  if (!validEmail(email)) {
    return res.status(400).json({ message: "Enter a valid email address." });
  }
  if (!validPassword(password)) {
    return res.status(400).json({ message: "Password must be at least 8 characters and no more than 72 UTF-8 bytes." });
  }
  if (await User.exists({ email })) {
    return res.status(409).json({ message: "An account with this email already exists." });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  let tenant;
  let admin;
  try {
    ({ tenant, admin } = await createTenantAndAdmin(
      {
        name: tenantName,
        slug: makeSlug(tenantName),
        vaultSalt: randomBytes(16).toString("hex"),
        planTier: "STARTER",
        isActive: true,
      },
      { fullName, email, passwordHash, role: "OrgAdmin" }
    ));
  } catch (error) {
    if (transactionUnsupported(error)) {
      return res.status(503).json({ message: "Workspace registration requires MongoDB Atlas or a replica-set database for atomic creation." });
    }
    throw error;
  }

  const token = signAccessToken(admin);
  res.cookie("token", token, { ...cookieOptions(), maxAge: 7 * 24 * 60 * 60 * 1000 });
  return res.status(201).json({ user: publicUser(admin), tenant: publicTenant(tenant) });
}

export async function login(req, res) {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");

  if (!validEmail(email) || !password) {
    return res.status(400).json({ message: "Enter a valid email and password." });
  }
  if (Buffer.byteLength(password, "utf8") > 72) {
    return res.status(400).json({ message: "Password cannot exceed 72 UTF-8 bytes." });
  }

  const account = await User.findOne({ email });
  if (!account || !(await bcrypt.compare(password, account.passwordHash))) {
    return res.status(401).json({ message: "Email or password is incorrect." });
  }

  const tenant = await Tenant.findOne({ _id: account.tenantId, isActive: true });
  if (!tenant) {
    return res.status(403).json({ message: "This workspace is inactive." });
  }

  const token = signAccessToken(account);
  res.cookie("token", token, { ...cookieOptions(), maxAge: 7 * 24 * 60 * 60 * 1000 });
  return res.json({ user: publicUser(account), tenant: publicTenant(tenant) });
}

export function logout(_req, res) {
  res.clearCookie("token", cookieOptions());
  return res.json({ message: "Signed out." });
}

export function currentSession(req, res) {
  return res.json({ user: publicUser(req.authUser), tenant: publicTenant(req.tenant) });
}

export async function inviteUser(req, res) {
  const fullName = String(req.body.fullName || "").trim();
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  const role = String(req.body.role || "");

  if (!fullName || fullName.length > 120 || !validEmail(email)) {
    return res.status(400).json({ message: "Enter a valid name and email address." });
  }
  if (!validPassword(password)) {
    return res.status(400).json({ message: "Password must be at least 8 characters and no more than 72 UTF-8 bytes." });
  }
  if (!ROLE_NAMES.has(role) || role === "OrgAdmin") {
    return res.status(400).json({ message: "Invited users can be BillingManager or Auditor." });
  }
  if (await User.exists({ email })) {
    return res.status(409).json({ message: "An account with this email already exists." });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const user = await User.create({
    tenantId: req.tenantId,
    fullName,
    email,
    passwordHash,
    role,
  });
  await recordAuditEvent({
    AuditEvent: req.models?.AuditEvent,
    req,
    action: "TEAM_MEMBER_INVITED",
    resource: "team",
    resourceId: user._id,
    payload: { email: user.email, role: user.role },
  });
  publishWorkspaceUpdate(req.tenantId, { resource: "team", action: "invited" });
  return res.status(201).json({ user: publicUser(user) });
}

export async function listTeamMembers(req, res) {
  const members = await User.find({ tenantId: req.tenantId })
    .sort({ createdAt: 1 })
    .select("_id fullName email role createdAt");
  return res.json({ members });
}

export function validateTeamMemberAction({ targetUserId, actorUserId, nextRole = null }) {
  if (!mongoose.Types.ObjectId.isValid(targetUserId)) {
    const error = new Error("Team member was not found.");
    error.statusCode = 404;
    throw error;
  }

  if (String(targetUserId) === String(actorUserId)) {
    const error = new Error("You cannot modify or remove your own OrgAdmin account.");
    error.statusCode = 400;
    throw error;
  }

  if (nextRole !== null && !ROLE_NAMES.has(nextRole)) {
    const error = new Error("Select OrgAdmin, BillingManager, or Auditor.");
    error.statusCode = 400;
    throw error;
  }
}

export async function updateTeamMemberRole(req, res) {
  const { memberId } = req.params;
  const role = String(req.body.role || "").trim();

  try {
    validateTeamMemberAction({ targetUserId: memberId, actorUserId: req.user.userId, nextRole: role });
  } catch (err) {
    return res.status(err.statusCode || 400).json({ message: err.message });
  }

  const member = await User.findOneAndUpdate(
    { _id: memberId, tenantId: req.tenantId },
    { $set: { role } },
    { new: true, runValidators: true }
  ).select("_id fullName email role createdAt");

  if (!member) {
    return res.status(404).json({ message: "Team member was not found." });
  }

  await recordAuditEvent({
    AuditEvent: req.models?.AuditEvent,
    req,
    action: "TEAM_MEMBER_ROLE_UPDATED",
    resource: "team",
    resourceId: member._id,
    payload: { email: member.email, role: member.role },
  });
  publishWorkspaceUpdate(req.tenantId, { resource: "team", action: "role-updated" });
  return res.json({ member });
}

export async function removeTeamMember(req, res) {
  const { memberId } = req.params;

  try {
    validateTeamMemberAction({ targetUserId: memberId, actorUserId: req.user.userId });
  } catch (err) {
    return res.status(err.statusCode || 400).json({ message: err.message });
  }

  const deleted = await User.findOneAndDelete({ _id: memberId, tenantId: req.tenantId });
  if (!deleted) {
    return res.status(404).json({ message: "Team member was not found." });
  }

  await recordAuditEvent({
    AuditEvent: req.models?.AuditEvent,
    req,
    action: "TEAM_MEMBER_REMOVED",
    resource: "team",
    resourceId: deleted._id,
    payload: { email: deleted.email, role: deleted.role },
  });
  publishWorkspaceUpdate(req.tenantId, { resource: "team", action: "member-removed" });
  return res.json({ removedMemberId: String(deleted._id) });
}

export async function registerSigningKey(req, res) {
  const keyId = String(req.body.keyId || "").trim();
  const publicKeySpkiBase64 = String(req.body.publicKeySpkiBase64 || "").trim();

  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(keyId) || !publicKeySpkiBase64) {
    return res.status(400).json({ message: "Provide a valid keyId and RSA public key." });
  }

  let publicKeyPem;
  try {
    const der = Buffer.from(publicKeySpkiBase64, "base64");
    const parsedKey = createPublicKey({ key: der, format: "der", type: "spki" });
    if (parsedKey.asymmetricKeyType !== "rsa") {
      return res.status(400).json({ message: "Only RSA public keys are supported for payload verification." });
    }
    publicKeyPem = parsedKey.export({ format: "pem", type: "spki" });
  } catch {
    return res.status(400).json({ message: "RSA public key could not be parsed." });
  }

  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  await SigningKey.findOneAndUpdate(
    { keyId },
    {
      $set: {
        tenantId: req.tenantId,
        userId: req.user.userId,
        keyId,
        publicKeyPem,
        algorithm: "RSASSA-PKCS1-v1_5-SHA256",
        expiresAt,
      },
    },
    { upsert: true, new: true }
  );

  return res.status(201).json({ registered: true, keyId, expiresAt });
}

export async function updateWorkspaceTier(req, res) {
  const planTier = String(req.body.planTier || "").trim().toUpperCase();
  if (!PLAN_TIERS.has(planTier)) {
    return res.status(400).json({ message: "Choose STARTER, GROWTH, or ENTERPRISE." });
  }

  const tenant = await Tenant.findOneAndUpdate(
    { _id: req.tenantId, isActive: true },
    { $set: { planTier } },
    { new: true, runValidators: true }
  );
  if (!tenant) {
    return res.status(404).json({ message: "Workspace was not found." });
  }

  await recordAuditEvent({
    AuditEvent: req.models?.AuditEvent,
    req,
    action: "WORKSPACE_TIER_UPDATED",
    resource: "workspace",
    resourceId: tenant._id,
    payload: { planTier },
  });
  publishWorkspaceUpdate(req.tenantId, { resource: "workspace", action: "tier-updated" });
  return res.json({ tenant: publicTenant(tenant) });
}
