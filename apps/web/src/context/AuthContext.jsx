import { createContext, useContext, useState, useEffect, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import {
  apiRequest,
  refreshAccessToken,
  setAccessToken,
  getActiveOrgId,
  setActiveOrgId,
  clearSessionStorage,
  setAuthFailureHandler
} from "../lib/api.js";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const navigate = useNavigate();
  const [user, setUser] = useState(null);
  const [organizations, setOrganizations] = useState([]);
  const [activeOrgId, setActiveOrgState] = useState(getActiveOrgId());
  const [loading, setLoading] = useState(true);

  const activeOrg =
    organizations.find((o) => o.id === activeOrgId) || organizations[0] || null;

  const switchOrg = useCallback((orgId) => {
    setActiveOrgId(orgId);
    setActiveOrgState(orgId);
  }, []);

  const loadOrganizations = useCallback(async () => {
    const res = await apiRequest("/organizations", { skipOrg: true });
    const list = res.organizations || [];
    setOrganizations(list);

    const savedId = getActiveOrgId();
    const exists = list.some((o) => o.id === savedId);
    if (!exists && list.length > 0) {
      switchOrg(list[0].id);
    } else if (list.length === 0) {
      switchOrg(null);
    }
    return list;
  }, [switchOrg]);

  const bootstrap = useCallback(async () => {
    try {
      // Silently exchange HttpOnly refresh cookie for a fresh in-memory access token
      const token = await refreshAccessToken();
      if (!token) {
        clearSessionStorage();
        setUser(null);
        setOrganizations([]);
        return;
      }

      const me = await apiRequest("/auth/me", { skipOrg: true });
      setUser(me.user);
      await loadOrganizations();
    } catch (err) {
      // Only clear session on genuine auth failures (401/403).
      // NEVER log users out on 429 rate-limits or transient 5xx responses.
      if (err?.status === 401 || err?.status === 403) {
        clearSessionStorage();
        setUser(null);
        setOrganizations([]);
      }
    } finally {
      setLoading(false);
    }
  }, [loadOrganizations]);

  useEffect(() => {
    setAuthFailureHandler(() => {
      setUser(null);
      setOrganizations([]);
      setActiveOrgState(null);
      navigate("/login", { replace: true });
    });
    bootstrap();
  }, [bootstrap, navigate]);

  const login = async (email, password) => {
    const res = await apiRequest("/auth/login", {
      method: "POST",
      skipAuth: true,
      skipOrg: true,
      body: { email, password }
    });
    setAccessToken(res.accessToken);
    setUser(res.user);
    await loadOrganizations();
    return res;
  };

  const register = async (name, email, password) => {
    const res = await apiRequest("/auth/register", {
      method: "POST",
      skipAuth: true,
      skipOrg: true,
      body: { name, email, password }
    });
    if (res.accessToken) {
      setAccessToken(res.accessToken);
      setUser(res.user);
      await loadOrganizations();
    }
    return res;
  };

  const logout = async () => {
    try {
      await apiRequest("/auth/logout", {
        method: "POST",
        skipOrg: true
      });
    } catch {
      // Clear local state even if request fails
    } finally {
      clearSessionStorage();
      setUser(null);
      setOrganizations([]);
      setActiveOrgState(null);
      navigate("/login", { replace: true });
    }
  };

  const createOrganization = async (name) => {
    const res = await apiRequest("/organizations", {
      method: "POST",
      skipOrg: true,
      body: { name }
    });
    await loadOrganizations();
    if (res.organization?.id) {
      switchOrg(res.organization.id);
    }
    return res.organization;
  };

  const role = activeOrg?.role || null;
  const canEditWorkflows = role === "OWNER" || role === "ADMIN" || role === "MEMBER";
  const canManageOrg = role === "OWNER" || role === "ADMIN";
  const isOwner = role === "OWNER";

  return (
    <AuthContext.Provider
      value={{
        user,
        organizations,
        activeOrg,
        role,
        canEditWorkflows,
        canManageOrg,
        isOwner,
        loading,
        login,
        register,
        logout,
        switchOrg,
        loadOrganizations,
        createOrganization
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
