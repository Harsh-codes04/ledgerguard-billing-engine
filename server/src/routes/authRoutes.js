import { Router } from "express";
import {
  currentSession,
  inviteUser,
  listTeamMembers,
  login,
  logout,
  registerSigningKey,
  registerTenant,
  removeTeamMember,
  updateTeamMemberRole,
  updateWorkspaceTier,
} from "../controllers/authController.js";
import { authMiddleware } from "../middleware/authMiddleware.js";
import { verifyPayloadSignatureMiddleware } from "../middleware/payloadSignatureMiddleware.js";
import { authorizeRoles } from "../middleware/rbacMiddleware.js";
import { tenantDbMiddleware } from "../middleware/tenantDbMiddleware.js";

const router = Router();

router.post("/register-tenant", registerTenant);
router.post("/login", login);
router.post("/logout", logout);
router.get("/me", authMiddleware, currentSession);
router.post("/signing-key", authMiddleware, registerSigningKey);
router.get("/team", authMiddleware, authorizeRoles("OrgAdmin"), listTeamMembers);
router.post("/invite", authMiddleware, authorizeRoles("OrgAdmin"), verifyPayloadSignatureMiddleware, tenantDbMiddleware, inviteUser);
router.patch("/team/:memberId/role", authMiddleware, authorizeRoles("OrgAdmin"), verifyPayloadSignatureMiddleware, tenantDbMiddleware, updateTeamMemberRole);
router.delete("/team/:memberId", authMiddleware, authorizeRoles("OrgAdmin"), verifyPayloadSignatureMiddleware, tenantDbMiddleware, removeTeamMember);
router.patch("/workspace-tier", authMiddleware, authorizeRoles("OrgAdmin"), verifyPayloadSignatureMiddleware, tenantDbMiddleware, updateWorkspaceTier);

export default router;
