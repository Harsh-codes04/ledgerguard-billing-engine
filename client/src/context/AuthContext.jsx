import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { io } from "socket.io-client";
import { clearPayloadSigningKey, ensurePayloadSigningKey } from "../crypto/payloadSigner.js";
import { API_ORIGIN, apiRequest } from "../services/api.js";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [tenant, setTenant] = useState(null);
  const [loading, setLoading] = useState(true);
  const [sessionError, setSessionError] = useState("");
  const [workspaceSocket, setWorkspaceSocket] = useState(null);
  const [realtimeStatus, setRealtimeStatus] = useState("offline");

  const saveSession = useCallback((session) => {
    setUser(session.user);
    setTenant(session.tenant);
    setSessionError("");
  }, []);

  useEffect(() => {
    let active = true;

    apiRequest("/auth/me")
      .then((session) => {
        if (active) saveSession(session);
      })
      .catch((error) => {
        if (active && error.status !== 401) setSessionError(error.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => { active = false; };
  }, [saveSession]);

  useEffect(() => {
    if (!user?.id) {
      clearPayloadSigningKey();
      setWorkspaceSocket(null);
      setRealtimeStatus("offline");
      return undefined;
    }

    ensurePayloadSigningKey((keyPayload) =>
      apiRequest("/auth/signing-key", { method: "POST", body: keyPayload })
    ).catch(() => {
      // RSA payload signing falls back gracefully if Web Crypto is unavailable.
    });

    const socket = io(API_ORIGIN, { withCredentials: true });
    setWorkspaceSocket(socket);
    setRealtimeStatus("connecting");
    socket.on("connect", () => {
      socket.emit("workspace:ping", (response) => {
        setRealtimeStatus(response?.connected ? "connected" : "offline");
      });
    });
    socket.on("disconnect", () => setRealtimeStatus("connecting"));
    socket.on("connect_error", () => setRealtimeStatus("offline"));

    return () => {
      socket.disconnect();
      setWorkspaceSocket((current) => current === socket ? null : current);
      setRealtimeStatus("offline");
    };
  }, [user?.id]);

  const login = useCallback(async (credentials) => {
    const session = await apiRequest("/auth/login", { method: "POST", body: credentials });
    saveSession(session);
    return session;
  }, [saveSession]);

  const registerTenant = useCallback(async (details) => {
    const session = await apiRequest("/auth/register-tenant", { method: "POST", body: details });
    saveSession(session);
    return session;
  }, [saveSession]);

  const logout = useCallback(async () => {
    try {
      await apiRequest("/auth/logout", { method: "POST" });
    } finally {
      clearPayloadSigningKey();
      setUser(null);
      setTenant(null);
    }
  }, []);

  const updateWorkspaceTier = useCallback(async (planTier) => {
    const data = await apiRequest("/auth/workspace-tier", {
      method: "PATCH",
      body: { planTier },
    });
    if (data?.tenant) setTenant(data.tenant);
    return data.tenant;
  }, []);

  const value = useMemo(() => ({
    user,
    tenant,
    loading,
    sessionError,
    workspaceSocket,
    realtimeStatus,
    login,
    registerTenant,
    logout,
    updateWorkspaceTier,
  }), [user, tenant, loading, sessionError, workspaceSocket, realtimeStatus, login, registerTenant, logout, updateWorkspaceTier]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used inside AuthProvider.");
  return context;
}
