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

const hasNonEmptyString = (val) => typeof val === "string" && val.trim().length > 0;

const getHeaderKey = (headers, targetLower) =>
  Object.keys(headers).find((k) => k.toLowerCase() === targetLower);

const getHeaderValue = (headers, targetLower) => {
  const key = getHeaderKey(headers, targetLower);
  return key ? headers[key] : undefined;
};

const applyBasicAuth = ({ slug, authType, vaultData = {}, headers }) => {
  const isExplicitBasic = authType === "http_basic";
  const hasUserPass =
    hasNonEmptyString(vaultData.username) && hasNonEmptyString(vaultData.password);
  const hasTwilioPair =
    hasNonEmptyString(vaultData.accountSid) && hasNonEmptyString(vaultData.authToken);
  const isTwilioConnector = slug === "twilio-whatsapp-send";

  if (!isExplicitBasic && !isTwilioConnector && !hasTwilioPair) {
    return null;
  }

  // Respect an explicitly supplied Authorization header
  if (getHeaderKey(headers, "authorization")) {
    return getHeaderValue(headers, "authorization");
  }

  const username = hasUserPass
    ? vaultData.username.trim()
    : hasTwilioPair
      ? vaultData.accountSid.trim()
      : null;
  const password = hasUserPass
    ? vaultData.password.trim()
    : hasTwilioPair
      ? vaultData.authToken.trim()
      : null;

  if (!username || !password) {
    throw new Error(
      'Credential is missing username/password (or accountSid/authToken) for Basic authentication'
    );
  }

  const encoded = Buffer.from(`${username}:${password}`).toString("base64");
  headers.Authorization = `Basic ${encoded}`;
  return encoded;
};

const serializeRequestBody = (resolvedBody, headers, bodyEncoding) => {
  const contentType = String(getHeaderValue(headers, "content-type") || "").toLowerCase();
  const useFormEncoding =
    bodyEncoding === "form_urlencoded" ||
    contentType.includes("application/x-www-form-urlencoded");

  if (useFormEncoding) {
    if (!getHeaderKey(headers, "content-type")) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
    }
    if (typeof resolvedBody === "string") {
      return resolvedBody;
    }
    if (resolvedBody && typeof resolvedBody === "object" && !Array.isArray(resolvedBody)) {
      const params = new URLSearchParams();
      for (const [key, val] of Object.entries(resolvedBody)) {
        if (BLOCKED_KEYS.has(key) || val === undefined || val === null) {
          continue;
        }
        params.append(key, String(val));
      }
      return params.toString();
    }
  }

  if (!getHeaderKey(headers, "content-type")) {
    headers["Content-Type"] = "application/json";
  }

  return typeof resolvedBody === "string"
    ? resolvedBody
    : JSON.stringify(resolvedBody);
};

const SENSITIVE_PREVIEW_KEYS = new Set([
  "authorization",
  "proxy-authorization",
  "password",
  "accountsid",
  "account_sid",
  "authtoken",
  "auth_token"
]);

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
    data.accessToken ??
    data.authToken ??
    data.password ??
    data.token ??
    data.bearerToken ??
    data.apiKey ??
    null;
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
  if (!authType || authType === "none" || authType === "http_basic") {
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

export const scrubVaultSecrets = (value, vaultData = {}, extraSecrets = null) => {
  const candidates = new Set();
  const extras = Array.isArray(extraSecrets)
    ? extraSecrets
    : extraSecrets
      ? [extraSecrets]
      : [];

  for (const item of extras) {
    if (typeof item === "string" && item.trim()) {
      const trimmed = item.trim();
      candidates.add(trimmed);
      candidates.add(encodeURIComponent(trimmed));
    }
  }

  if (vaultData && typeof vaultData === "object") {
    for (const val of Object.values(vaultData)) {
      if (typeof val === "string" && val.trim()) {
        const trimmed = val.trim();
        candidates.add(trimmed);
        candidates.add(encodeURIComponent(trimmed));
      }
    }
  }

  const secrets = Array.from(candidates).sort((a, b) => b.length - a.length);

  const scrubText = (input) => {
    let text = String(input ?? "");
    for (const secret of secrets) {
      text = scrubSecret(text, secret);
    }
    // Also redact raw Basic/Bearer header credentials if present in text
    text = text.replace(/\b(Basic|Bearer)\s+[A-Za-z0-9+/=._-]+/gi, "$1 [REDACTED]");
    return text;
  };

  if (typeof value === "string") {
    return scrubText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubVaultSecrets(item, vaultData, extraSecrets));
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_PREVIEW_KEYS.has(k.toLowerCase())) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = scrubVaultSecrets(v, vaultData, extraSecrets);
      }
    }
    return out;
  }
  return value;
};

const collectRuntimePlaceholders = (input, found = new Set()) => {
  const pattern = /\{\{\s*([^{}]+?)\s*\}\}/g;
  if (typeof input === "string") {
    let match;
    while ((match = pattern.exec(input)) !== null) {
      const path = match[1].trim();
      if (!path.startsWith("vault.") && !path.startsWith("config.")) {
        found.add(path);
      }
    }
  } else if (Array.isArray(input)) {
    input.forEach((item) => collectRuntimePlaceholders(item, found));
  } else if (input && typeof input === "object") {
    Object.values(input).forEach((v) => collectRuntimePlaceholders(v, found));
  }
  return Array.from(found);
};

export const previewConnectorExecution = async (
  config,
  context = {},
  runtime = {}
) => {
  const blueprintLoader = runtime.blueprintLoader || getActiveConnectorBySlug;
  const credentialLoader = runtime.credentialLoader || getDecryptedCredential;
  const validateUrl = runtime.urlValidator || assertSafeHttpUrl;

  if (!config?.slug) {
    throw new Error("Please select an app integration before running a dry run.");
  }

  const blueprint = await blueprintLoader(config.slug);
  if (!blueprint || !blueprint.isActive) {
    throw new Error(`Active connector blueprint not found: ${config.slug}`);
  }

  const template = blueprint.requestTemplate || {};
  const warnings = [];

  const { vaultData, secretToScrub } = await loadVaultCredential({
    authType: blueprint.authType,
    credentialId: config.credentialId,
    organizationId: runtime.organizationId,
    credentialLoader
  });

  let basicAuthSecret = null;

  try {
    const fieldValues = resolveConnectorConfigFields(blueprint, config.config);
    const runtimePlaceholders = collectRuntimePlaceholders(fieldValues);
    if (runtimePlaceholders.length > 0) {
      warnings.push(
        `Runtime placeholders (${runtimePlaceholders.join(", ")}) will be populated when the workflow executes.`
      );
    }

    const baseScope = {
      ...context,
      vault: vaultData
    };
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

    basicAuthSecret = applyBasicAuth({
      slug: blueprint.slug,
      authType: blueprint.authType,
      vaultData,
      headers
    });

    const method = (template.method || "GET").toUpperCase();
    const hasBody =
      template.bodyTemplate !== undefined && method !== "GET" && method !== "DELETE";

    let bodyPreview = undefined;
    if (hasBody) {
      const resolvedBody = interpolateObject(template.bodyTemplate, scope);
      const isForm =
        template.bodyEncoding === "form_urlencoded" ||
        String(getHeaderValue(headers, "content-type") || "")
          .toLowerCase()
          .includes("application/x-www-form-urlencoded");
      if (isForm) {
        bodyPreview = serializeRequestBody(resolvedBody, headers, template.bodyEncoding);
      } else {
        if (!getHeaderKey(headers, "content-type")) {
          headers["Content-Type"] = "application/json";
        }
        bodyPreview = resolvedBody;
      }
    }

    const extraSecrets = [secretToScrub, basicAuthSecret].filter(Boolean);
    const scrubbedUrl = scrubVaultSecrets(urlObj.toString(), vaultData, extraSecrets);
    if (scrubbedUrl.includes("/bot/")) {
      warnings.push(
        "The Telegram bot token segment in the URL is empty. Check that your Vault credential contains a non-empty \"token\" key."
      );
    }

    return {
      ok: true,
      dryRun: true,
      slug: blueprint.slug,
      name: blueprint.name,
      authType: blueprint.authType,
      credentialLoaded: Boolean(config.credentialId),
      vaultKeysFound: Object.keys(vaultData),
      method,
      url: scrubbedUrl,
      headers: scrubVaultSecrets(headers, vaultData, extraSecrets),
      body:
        bodyPreview !== undefined
          ? scrubVaultSecrets(bodyPreview, vaultData, extraSecrets)
          : undefined,
      warnings
    };
  } catch (error) {
    const extraSecrets = [secretToScrub, basicAuthSecret].filter(Boolean);
    throw new Error(scrubVaultSecrets(error?.message || String(error), vaultData, extraSecrets));
  }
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

    let basicAuthSecret = null;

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

      basicAuthSecret = applyBasicAuth({
        slug: blueprint.slug,
        authType: blueprint.authType,
        vaultData,
        headers
      });

      const method = (template.method || "GET").toUpperCase();
      const hasBody =
        template.bodyTemplate !== undefined && method !== "GET" && method !== "DELETE";

      let body;
      if (hasBody) {
        const resolvedBody = interpolateObject(template.bodyTemplate, scope);
        body = serializeRequestBody(resolvedBody, headers, template.bodyEncoding);
      }

      const extraSecrets = [secretToScrub, basicAuthSecret].filter(Boolean);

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
        const snippet = scrubVaultSecrets(String(rawText), vaultData, extraSecrets).slice(0, 250);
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

      const scrubbedOutput = scrubVaultSecrets(transformed, vaultData, extraSecrets);

      return {
        slug: config.slug,
        status: response.status,
        ok: response.ok,
        body: scrubbedOutput,
        data: scrubbedOutput
      };
    } catch (error) {
      const extraSecrets = [secretToScrub, basicAuthSecret].filter(Boolean);
      if (error?.name === "TimeoutError" || error?.name === "AbortError") {
        throw new Error(
          `Connector "${config.slug}" timed out after ${config.timeoutMs || 10000}ms`
        );
      }
      throw new Error(scrubVaultSecrets(error?.message || String(error), vaultData, extraSecrets));
    }
  }
};