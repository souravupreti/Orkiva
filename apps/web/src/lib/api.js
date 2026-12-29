const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL || "http://localhost:3000/api";

const LEGACY_ACCESS_TOKEN_KEY = "orkiva_access_token";
const ACTIVE_ORG_KEY = "orkiva_active_org_id";

// Access token lives strictly in JS memory (never persisted to localStorage)
let inMemoryAccessToken = null;
let refreshInFlight = null;
let onAuthFailure = null;

export const setAuthFailureHandler = (handler) => {
  onAuthFailure = handler;
};

export const getAccessToken = () => inMemoryAccessToken;

export const setAccessToken = (token) => {
  inMemoryAccessToken = token || null;
  // Clean up any legacy token stored by older builds
  localStorage.removeItem(LEGACY_ACCESS_TOKEN_KEY);
};

export const getActiveOrgId = () => localStorage.getItem(ACTIVE_ORG_KEY);

export const setActiveOrgId = (orgId) => {
  if (orgId) {
    localStorage.setItem(ACTIVE_ORG_KEY, orgId);
  } else {
    localStorage.removeItem(ACTIVE_ORG_KEY);
  }
};

export const clearSessionStorage = () => {
  inMemoryAccessToken = null;
  localStorage.removeItem(LEGACY_ACCESS_TOKEN_KEY);
  localStorage.removeItem(ACTIVE_ORG_KEY);
};

export class ApiError extends Error {
  constructor(message, status, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const formatErrorMessage = (payload, fallbackStatus) => {
  if (!payload || typeof payload !== "object") {
    return `Request failed (${fallbackStatus})`;
  }

  if (Array.isArray(payload.errors) && payload.errors.length > 0) {
    const first = payload.errors[0];
    const fieldPrefix = first.field ? `${first.field}: ` : "";
    return `${payload.message || "Validation error"} (${fieldPrefix}${first.message})`;
  }

  return payload.message || `Request failed (${fallbackStatus})`;
};

export const refreshAccessToken = async () => {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      const response = await fetch(`${API_BASE_URL}/auth/refresh`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" }
      });

      if (!response.ok) {
        return null;
      }

      const data = await response.json();
      if (data?.accessToken) {
        setAccessToken(data.accessToken);
        return data.accessToken;
      }
      return null;
    })().finally(() => {
      refreshInFlight = null;
    });
  }

  return refreshInFlight;
};

export const apiRequest = async (
  path,
  { method = "GET", body, skipAuth = false, skipOrg = false, _retried = false } = {}
) => {
  const headers = {};
  const token = getAccessToken();
  const orgId = getActiveOrgId();

  if (!skipAuth && token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (!skipOrg && orgId) {
    headers["x-organization-id"] = orgId;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    method,
    credentials: "include",
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });

  if (
    response.status === 401 &&
    !skipAuth &&
    !_retried &&
    !path.startsWith("/auth/login") &&
    !path.startsWith("/auth/register") &&
    !path.startsWith("/auth/refresh")
  ) {
    const newToken = await refreshAccessToken();
    if (newToken) {
      return apiRequest(path, {
        method,
        body,
        skipAuth,
        skipOrg,
        _retried: true
      });
    }

    clearSessionStorage();
    if (onAuthFailure) {
      onAuthFailure();
    }
    throw new ApiError("Session expired. Please log in again.", 401);
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    throw new ApiError(
      formatErrorMessage(payload, response.status),
      response.status,
      payload
    );
  }

  return payload;
};

export const getApiBaseUrl = () => API_BASE_URL;
