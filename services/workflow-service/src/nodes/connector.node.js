import { actionConnectorConfigSchema } from "@orkiva/shared-contracts";
import { interpolateTemplate, interpolateObject } from "../engine/template-interpolator.js";
import { getDecryptedCredential } from "../credentials/credential-service.js";
import { getActiveConnectorBySlug } from "../connectors/connector-service.js";
import { assertSafeHttpUrl } from "./http-request.node.js";
import { scrubSecret } from "./llm.node.js";

const BLOCKED_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const BLOCKED_HEADER_KEYS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection"
]);

export const transformSheetsMatrixToObjects = (payload) => {
  const matrix = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.values)
      ? payload.values
      : [];

  if (matrix.length < 2 || !Array.isArray(matrix[0])) {
    return [];
  }

  const headers = matrix[0].map((cell) => String(cell ?? "").trim());
  const rows = [];

  for (let r = 1; r < matrix.length; r++) {
    const rowValues = Array.isArray(matrix[r]) ? matrix[r] : [];
    const obj = {};

    for (let c = 0; c < headers.length; c++) {
      const key = headers[c];
      if (!key || BLOCKED_KEYS.has(key)) {
        continue;
      }
      obj[key] = rowValues[c] !== undefined ? rowValues[c] : "";
    }

    rows.push(obj);
  }

  return rows;
};

export const applyConnectorResponseTransform = (data, transform = "json") => {
  if (transform === "sheets_matrix_to_objects") {
    return transformSheetsMatrixToObjects(data);
  }
  return data;
};

const loadVaultCredential = async ({
  authType,
  credentialId,
  organizationId,
  credentialLoader
}) => {
  const requiresAuth = Boolean(authType && authType !== "none");

  if (!credentialId) {
    if (requiresAuth) {
      throw new Error(`credentialId is required for connector authType "${authType}"`);
    }
    return { vaultData: {}, secretToScrub: null };
  }

  if (!organizationId) {
    throw new Error("Organization context is required to resolve connector credential");
  }

  const credential = await credentialLoader(credentialId, organizationId);
  const data = credential?.data ?? {};

  const secretCandidate =
    data.accessToken ?? data.token ?? data.bearerToken ?? data.apiKey ?? null;
  const secretToScrub =
    typeof secretCandidate === "string" && secretCandidate.trim()
      ? secretCandidate.trim()
      : null;

  return { vaultData: data, secretToScrub };
};

const resolveAuthInjection = ({
  authType,
  vaultData = {},
  headers,
  urlObj
}) => {
  if (!authType || authType === "none") {
    return;
  }

  const normalizedAuth = authType === "http_bearer" ? "bearer" : authType;

  if (normalizedAuth === "bearer" || normalizedAuth === "oauth2") {
    const token =
      vaultData.accessToken ?? vaultData.token ?? vaultData.bearerToken;
    if (typeof token === "string" && token.trim()) {
      headers.Authorization = `Bearer ${token.trim()}`;
      return;
    }
    if (
      normalizedAuth === "oauth2" &&
      typeof vaultData.apiKey === "string" &&
      vaultData.apiKey.trim()
    ) {
      urlObj.searchParams.set("key", vaultData.apiKey.trim());
      return;
    }
    throw new Error(
      normalizedAuth === "oauth2"
        ? 'Credential is missing accessToken/token (or fallback apiKey) for authType "oauth2"'
        : `Credential is missing token/accessToken for authType "${authType}"`
    );
  }

  if (normalizedAuth === "api_key") {
    const apiKey = vaultData.apiKey ?? vaultData.token;
    if (typeof apiKey !== "string" || !apiKey.trim()) {
      throw new Error('Credential is missing apiKey/token for authType "api_key"');
    }

    if (typeof vaultData.queryParam === "string" && vaultData.queryParam.trim()) {
      urlObj.searchParams.set(vaultData.queryParam.trim(), apiKey.trim());
      return;
    }

    const headerName =
      typeof vaultData.headerName === "string" && vaultData.headerName.trim()
        ? vaultData.headerName.trim()
        : "x-api-key";
    if (
      BLOCKED_HEADER_KEYS.has(headerName.toLowerCase()) ||
      /[\r\n]/.test(headerName)
    ) {
      throw new Error("Invalid credential header name");
    }

    headers[headerName] = apiKey.trim();
    return;
  }

  throw new Error(`Unsupported connector authType: ${authType}`);
};

const resolveConnectorConfigFields = (blueprint, rawConfig = {}) => {
  const resolved = {};
  const inputFields = Array.isArray(blueprint.inputFields) ? blueprint.inputFields : [];

  for (const field of inputFields) {
    const provided = Object.hasOwn(rawConfig, field.key)
      ? rawConfig[field.key]
      : undefined;
    const value = provided !== undefined ? provided : field.defaultValue;

    if (
      field.required &&
      (value === undefined || value === null || String(value).trim() === "")
    ) {
      throw new Error(
        `Missing required connector field "${field.label || field.key}" (${field.key})`
      );
    }

    if (value !== undefined) {
      resolved[field.key] = value;
    }
  }

  for (const [key, val] of Object.entries(rawConfig)) {
    if (!BLOCKED_KEYS.has(key) && !Object.hasOwn(resolved, key)) {
      resolved[key] = val;
    }
  }

  return resolved;
};

export const connectorNode = {
  type: "action.connector",
  category: "action",
  name: "Connector Action",
  description: "Executes an admin-registered ConnectorBlueprint using Vault credentials",

  configSchema: actionConnectorConfigSchema,

  async execute(config, context, runtime = {}) {
    const blueprintLoader = runtime.blueprintLoader || getActiveConnectorBySlug;
    const credentialLoader = runtime.credentialLoader || getDecryptedCredential;
    const fetchImpl = runtime.fetchImpl || fetch;
    const validateUrl = runtime.urlValidator || assertSafeHttpUrl;

    const blueprint = await blueprintLoader(config.slug);
    if (!blueprint || !blueprint.isActive) {
      throw new Error(`Active connector blueprint not found: ${config.slug}`);
    }

    const template = blueprint.requestTemplate || {};
    const fieldValues = resolveConnectorConfigFields(blueprint, config.config);

    const { vaultData, secretToScrub } = await loadVaultCredential({
      authType: blueprint.authType,
      credentialId: config.credentialId,
      organizationId: runtime.organizationId,
      credentialLoader
    });

    const baseScope = {
      ...context,
      vault: vaultData
    };

    try {
      const scope = {
        ...baseScope,
        config: interpolateObject(fieldValues, baseScope)
      };

      const rawUrl = interpolateTemplate(template.url, scope);
      const urlObj = await validateUrl(rawUrl);

      if (template.query && typeof template.query === "object") {
        for (const [key, val] of Object.entries(template.query)) {
          if (BLOCKED_KEYS.has(key)) continue;
          const resolvedVal = interpolateTemplate(String(val), scope);
          if (resolvedVal !== "") {
            urlObj.searchParams.set(key, resolvedVal);
          }
        }
      }

      const headers = {};
      if (template.headers && typeof template.headers === "object") {
        for (const [key, val] of Object.entries(template.headers)) {
          if (BLOCKED_KEYS.has(key) || BLOCKED_HEADER_KEYS.has(key.toLowerCase())) {
            continue;
          }
          headers[key] = interpolateTemplate(String(val), scope);
        }
      }

      resolveAuthInjection({
        authType: blueprint.authType,
        vaultData,
        headers,
        urlObj
      });

      const method = (template.method || "GET").toUpperCase();
      const hasBody =
        template.bodyTemplate !== undefined && method !== "GET" && method !== "DELETE";

      let body;
      if (hasBody) {
        const resolvedBody = interpolateObject(template.bodyTemplate, scope);
        body =
          typeof resolvedBody === "string"
            ? resolvedBody
            : JSON.stringify(resolvedBody);
        if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
          headers["Content-Type"] = "application/json";
        }
      }

      const response = await fetchImpl(urlObj.toString(), {
        method,
        headers,
        body,
        redirect: "error",
        signal: AbortSignal.timeout(config.timeoutMs || 10000)
      });

      const rawText = await response.text();
      let parsedBody = rawText;

      if (rawText) {
        try {
          parsedBody = JSON.parse(rawText);
        } catch {
          parsedBody = rawText;
        }
      }

      if (!response.ok) {
        const snippet = scrubSecret(String(rawText), secretToScrub).slice(0, 250);
        throw new Error(
          `Connector "${config.slug}" failed (${response.status}): ${snippet}`
        );
      }

      let transformed = applyConnectorResponseTransform(
        parsedBody,
        blueprint.responseTransform
      );

      if (
        blueprint.responseTransform === "sheets_matrix_to_objects" &&
        Array.isArray(transformed) &&
        fieldValues.maxRows !== undefined
      ) {
        const cap = Number(fieldValues.maxRows);
        if (Number.isFinite(cap) && cap > 0) {
          transformed = transformed.slice(0, Math.floor(cap));
        }
      }

      return {
        slug: config.slug,
        status: response.status,
        ok: response.ok,
        body: transformed,
        data: transformed
      };
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError") {
        throw new Error(
          `Connector "${config.slug}" timed out after ${config.timeoutMs || 10000}ms`
        );
      }
      throw new Error(scrubSecret(error?.message || String(error), secretToScrub));
    }
  }
};