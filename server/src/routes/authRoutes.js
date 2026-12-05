import { Router } from "express";
import {
  currentSession,
  inviteUser,
  listTeamMembers,
  login,
  logout,
  registerSigningKey,
  registerTenant,
  updateWorkspaceTier,
} from "../controllers/authController.js";
import { authMiddleware } from "../middleware/authMiddleware.js";
import { authorizeRoles } from "../middleware/rbacMiddleware.js";

const router = Router();

router.post("/register-tenant", registerTenant);
router.post("/login", login);
router.post("/logout", logout);
router.get("/me", authMiddleware, currentSession);
router.post("/signing-key", authMiddleware, registerSigningKey);
router.get("/team", authMiddleware, authorizeRoles("OrgAdmin"), listTeamMembers);
router.post("/invite", authMiddleware, authorizeRoles("OrgAdmin"), inviteUser);
router.patch("/workspace-tier", authMiddleware, authorizeRoles("OrgAdmin"), updateWorkspaceTier);

export default router;
