import dns from "node:dns/promises";
import net from "node:net";
import { z } from "zod";
import { env } from "../config/env.js";
import {
  interpolateTemplate,
  interpolateObject
} from "../engine/template-interpolator.js";
import { getDecryptedCredential } from "../credentials/credential-service.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BLOCKED_HEADER_KEYS = new Set(["__proto__", "prototype", "constructor"]);

const ALWAYS_BLOCKED_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.goog"
]);

const isPrivateIpv4 = (ip) => {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }

  const [a, b] = parts;

  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
};

const isPrivateIp = (ip) => {
  const normalized = ip.toLowerCase();
  const version = net.isIP(normalized);

  if (version === 4) {
    return isPrivateIpv4(normalized);
  }

  if (version === 6) {
    if (normalized === "::1" || normalized === "::") {
      return true;
    }
    if (normalized.startsWith("::ffff:")) {
      return isPrivateIpv4(normalized.slice("::ffff:".length));
    }
    // Unique local (fc00::/7) and link-local (fe80::/10)
    if (/^(fc|fd|fe8|fe9|fea|feb)/.test(normalized)) {
      return true;
    }
  }

  return false;
};

export const assertSafeHttpUrl = async (rawUrl) => {
  let parsed;

  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid HTTP URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");

  // Always block cloud metadata endpoints, even in dev mode
  if (ALWAYS_BLOCKED_HOSTS.has(hostname)) {
    throw new Error(`Blocked metadata host: ${hostname}`);
  }

  if (env.allowPrivateWebhookTargets) {
    return parsed;
  }

  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw new Error(`Blocked loopback host: ${hostname}`);
  }

  if (net.isIP(hostname) && isPrivateIp(hostname)) {
    throw new Error(`Blocked private or loopback IP: ${hostname}`);
  }

  if (!net.isIP(hostname)) {
    const addresses = await dns.lookup(hostname, { all: true });
    for (const entry of addresses) {
      if (ALWAYS_BLOCKED_HOSTS.has(entry.address) || isPrivateIp(entry.address)) {
        throw new Error(
          `Blocked private or metadata IP resolved for host: ${hostname}`
        );
      }
    }
  }

  return parsed;
};

export const httpRequestNode = {
  type: "action.http_request",
  category: "action",
  name: "HTTP Request",
  description: "Sends an outbound HTTP request with SSRF protection",

  configSchema: z.object({
    url: z.string().trim().min(1),
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).default("GET"),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.unknown().optional(),
    credentialId: z.string().regex(UUID_PATTERN, "Invalid credential ID format").optional(),
    timeoutMs: z.number().int().min(100).max(15000).default(10000)
  }),

  async execute(config, context, runtime = {}) {
    const resolvedUrl = interpolateTemplate(config.url, context);
    const parsedUrl = await assertSafeHttpUrl(resolvedUrl);

    const headers = config.headers
      ? interpolateObject(config.headers, context)
      : {};

    if (config.credentialId) {
      if (!runtime?.organizationId) {
        throw new Error("Organization context is required to resolve credential");
      }

      const credential = await getDecryptedCredential(
        config.credentialId,
        runtime.organizationId
      );
      const data = credential.data ?? {};

      if (credential.provider === "http_bearer" || typeof data.bearerToken === "string" || typeof data.token === "string") {
        const token = data.token ?? data.bearerToken;
        if (typeof token !== "string" || !token) {
          throw new Error("Bearer credential is missing token");
        }
        headers.Authorization = `Bearer ${token}`;
      } else if (credential.provider === "http_api_key" || typeof data.apiKey === "string") {
        const headerName =
          typeof data.headerName === "string" && data.headerName.trim()
            ? data.headerName.trim()
            : "x-api-key";
        if (BLOCKED_HEADER_KEYS.has(headerName.toLowerCase())) {
          throw new Error("Invalid credential header name");
        }
        if (typeof data.apiKey !== "string" || !data.apiKey) {
          throw new Error("API key credential is missing apiKey");
        }
        headers[headerName] = data.apiKey;
      } else if (data.headers && typeof data.headers === "object") {
        for (const [k, v] of Object.entries(data.headers)) {
          if (BLOCKED_HEADER_KEYS.has(k.toLowerCase()) || typeof v !== "string") {
            continue;
          }
          headers[k] = v;
        }
      }
    }

    const hasBody =
      config.body !== undefined &&
      config.method !== "GET" &&
      config.method !== "DELETE";

    let requestBody;

    if (hasBody) {
      const resolvedBody = interpolateObject(config.body, context);
      if (typeof resolvedBody === "string") {
        requestBody = resolvedBody;
      } else {
        requestBody = JSON.stringify(resolvedBody);
        const hasContentType = Object.keys(headers).some(
          (k) => k.toLowerCase() === "content-type"
        );
        if (!hasContentType) {
          headers["Content-Type"] = "application/json";
        }
      }
    }

    let response;

    try {
      response = await fetch(parsedUrl.toString(), {
        method: config.method,
        headers,
        body: requestBody,
        redirect: "error",
        signal: AbortSignal.timeout(config.timeoutMs)
      });
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError") {
        throw new Error(`HTTP request timed out after ${config.timeoutMs}ms`);
      }
      throw new Error(`HTTP request failed: ${error?.message || String(error)}`);
    }

    const responseHeaders = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });

    const contentType = response.headers.get("content-type") || "";
    let body;

    if (contentType.toLowerCase().includes("application/json")) {
      try {
        body = await response.json();
      } catch {
        body = await response.text();
      }
    } else {
      body = await response.text();
    }

    return {
      status: response.status,
      ok: response.ok,
      headers: responseHeaders,
      body
    };
  }
};
