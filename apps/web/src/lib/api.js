const API_BASE_URL =
  (typeof import.meta !== "undefined" && import.meta.env?.VITE_API_BASE_URL) ||
  "http://localhost:3000/api";

const LEGACY_ACCESS_TOKEN_KEY = "orkiva_access_token";
const ACTIVE_ORG_KEY = "orkiva_active_org_id";
const RATE_LIMIT_TOAST_DEBOUNCE_MS = 5000;
const MAX_GET_RATE_LIMIT_RETRIES = 2;

// Access token lives strictly in JS memory (never persisted to localStorage)
let inMemoryAccessToken = null;
let refreshInFlight = null;
let onAuthFailure = null;
let onRateLimit = null;
let lastRateLimitToastAt = 0;

// Active GET requests keyed by method:path:orgId:skipAuth for deduplication
const inFlightGets = new Map();

const hasLocalStorage = () => typeof localStorage !== "undefined";

export const setAuthFailureHandler = (handler) => {
  onAuthFailure = handler;
};

export const setRateLimitHandler = (handler) => {
  onRateLimit = handler;
};

export const notifyRateLimit = (
  message = "Too many requests — retrying shortly"
) => {
  const now = Date.now();
  if (now - lastRateLimitToastAt < RATE_LIMIT_TOAST_DEBOUNCE_MS) {
    return false;
  }
  lastRateLimitToastAt = now;
  if (onRateLimit) {
    onRateLimit(message);
  }
  return true;
};

export const resetRateLimitToastDebounce = () => {
  lastRateLimitToastAt = 0;
};

export const getAccessToken = () => inMemoryAccessToken;

export const setAccessToken = (token) => {
  inMemoryAccessToken = token || null;
  if (hasLocalStorage()) {
    localStorage.removeItem(LEGACY_ACCESS_TOKEN_KEY);
  }
};

export const getActiveOrgId = () =>
  hasLocalStorage() ? localStorage.getItem(ACTIVE_ORG_KEY) : null;

export const setActiveOrgId = (orgId) => {
  if (!hasLocalStorage()) return;
  if (orgId) {
    localStorage.setItem(ACTIVE_ORG_KEY, orgId);
  } else {
    localStorage.removeItem(ACTIVE_ORG_KEY);
  }
};

export const clearSessionStorage = () => {
  inMemoryAccessToken = null;
  if (hasLocalStorage()) {
    localStorage.removeItem(LEGACY_ACCESS_TOKEN_KEY);
    localStorage.removeItem(ACTIVE_ORG_KEY);
  }
};

export class ApiError extends Error {
  constructor(message, status, details, retryAfterMs = null) {
    super(message);
    this.status = status;
    this.details = details;
    this.retryAfterMs = retryAfterMs;
  }
}

export const parseRetryAfterMs = (headerValue, nowMs = Date.now()) => {
  if (!headerValue || typeof headerValue !== "string") {
    return null;
  }
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  const asSeconds = Number(trimmed);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.min(Math.max(Math.round(asSeconds * 1000), 500), 30000);
  }

  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    const delta = parsedDate - nowMs;
    if (delta <= 0) return 500;
    return Math.min(Math.max(Math.round(delta), 500), 30000);
  }

  return null;
};

export const computeBackoffDelayMs = (
  attempt = 0,
  retryAfterMs = null,
  randomFn = Math.random
) => {
  if (typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    const jitter = Math.round(randomFn() * 300);
    return Math.min(retryAfterMs + jitter, 30000);
  }

  const base = Math.min(1000 * 2 ** Math.max(0, attempt), 15000);
  const jitter = Math.round(randomFn() * 400);
  return base + jitter;
};

const sleepWithSignal = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new DOMException("Aborted", "AbortError"));
      return;
    }

    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);

    const onAbort = () => {
      cleanup();
      reject(signal.reason || new DOMException("Aborted", "AbortError"));
    };

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };

    signal?.addEventListener("abort", onAbort, { once: true });
  });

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

// Returns:
// - accessToken string on 200
// - null ONLY on genuine auth failure (401 / 403)
// - throws ApiError on 429 or transient 5xx so callers NEVER log users out
export const refreshAccessToken = async () => {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      const response = await fetch(`${API_BASE_URL}/auth/refresh`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" }
      });

      if (response.status === 401 || response.status === 403) {
        return null;
      }

      if (response.status === 429) {
        const retryAfterMs = parseRetryAfterMs(response.headers?.get?.("retry-after"));
        notifyRateLimit("Too many requests — retrying shortly");
        throw new ApiError(
          "Too many requests — retrying shortly",
          429,
          null,
          retryAfterMs
        );
      }

      if (!response.ok) {
        throw new ApiError(
          `Temporary server error (${response.status})`,
          response.status,
          null
        );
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

const executeRequest = async (
  path,
  {
    method = "GET",
    body,
    skipAuth = false,
    skipOrg = false,
    signal,
    _retried = false,
    _rateLimitAttempt = 0
  } = {}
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
    signal,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });

  // Handle 429 with Retry-After + exponential backoff + jitter (NEVER logs out)
  if (response.status === 429) {
    const retryAfterMs = parseRetryAfterMs(response.headers?.get?.("retry-after"));
    notifyRateLimit("Too many requests — retrying shortly");

    const upperMethod = method.toUpperCase();
    if (upperMethod === "GET" && _rateLimitAttempt < MAX_GET_RATE_LIMIT_RETRIES) {
      const delayMs = computeBackoffDelayMs(_rateLimitAttempt, retryAfterMs);
      await sleepWithSignal(delayMs, signal);
      return executeRequest(path, {
        method,
        body,
        skipAuth,
        skipOrg,
        signal,
        _retried,
        _rateLimitAttempt: _rateLimitAttempt + 1
      });
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    throw new ApiError(
      "Too many requests — retrying shortly",
      429,
      payload,
      retryAfterMs
    );
  }

  // Handle genuine 401 token expiry (NEVER logout on 429 or transient 5xx)
  if (
    response.status === 401 &&
    !skipAuth &&
    !_retried &&
    !path.startsWith("/auth/login") &&
    !path.startsWith("/auth/register") &&
    !path.startsWith("/auth/refresh")
  ) {
    let newToken = null;
    try {
      newToken = await refreshAccessToken();
    } catch (refreshError) {
      // Refresh hit 429 / 5xx / network error — propagate WITHOUT logging out
      throw refreshError;
    }

    if (newToken) {
      return executeRequest(path, {
        method,
        body,
        skipAuth,
        skipOrg,
        signal,
        _retried: true,
        _rateLimitAttempt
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

export const apiRequest = async (path, options = {}) => {
  const method = (options.method || "GET").toUpperCase();
  const canDedupe =
    method === "GET" &&
    options.dedupe !== false &&
    !options.signal;

  if (!canDedupe) {
    return executeRequest(path, options);
  }

  const orgId = options.skipOrg ? "" : getActiveOrgId() || "";
  const dedupeKey = `${method}:${path}:${orgId}:${options.skipAuth ? "0" : "1"}`;

  if (inFlightGets.has(dedupeKey)) {
    return inFlightGets.get(dedupeKey);
  }

  const promise = executeRequest(path, options).finally(() => {
    inFlightGets.delete(dedupeKey);
  });

  inFlightGets.set(dedupeKey, promise);
  return promise;
};

export const getApiBaseUrl = () => API_BASE_URL;
