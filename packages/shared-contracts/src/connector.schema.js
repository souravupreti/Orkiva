import { z } from "zod";

const BLOCKED_KEYS = new Set(["__proto__", "prototype", "constructor"]);

const BLOCKED_HEADER_NAMES = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie"
]);

const BLOCKED_LITERAL_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.internal"
]);

const isPrivateIpv4Literal = (hostname) => {
  const parts = hostname.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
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

export const validateConnectorTemplateUrl = (rawUrl) => {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return { valid: false, message: "Request URL is required" };
  }

  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return { valid: false, message: "Request URL must start with http:// or https://" };
  }

  // Replace {{...}} placeholders with safe dummy tokens solely for URL parsing
  const probeUrl = trimmed.replace(/\{\{[^{}]+\}\}/g, "placeholder");
  let parsed;
  try {
    parsed = new URL(probeUrl);
  } catch {
    return { valid: false, message: "Request URL is not a valid URL format" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { valid: false, message: "Only http:// and https:// URLs are allowed" };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    BLOCKED_LITERAL_HOSTS.has(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    isPrivateIpv4Literal(host)
  ) {
    return {
      valid: false,
      message: `Blocked internal or metadata host in URL: ${host}`
    };
  }

  return { valid: true };
};

export const connectorInputFieldSchema = z.object({
  key: z
    .string()
    .trim()
    .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, "Field key must be a valid identifier")
    .max(60)
    .refine((k) => !BLOCKED_KEYS.has(k), "Reserved field key is not allowed"),
  label: z.string().trim().min(1, "Field label is required").max(80),
  type: z
    .enum(["text", "string", "number", "boolean", "url", "email", "textarea", "json"])
    .default("text"),
  required: z.boolean().default(false),
  defaultValue: z.unknown().optional(),
  placeholder: z.string().max(200).optional()
});

const safeHeaderRecordSchema = z
  .record(z.string(), z.string())
  .default({})
  .superRefine((headers, ctx) => {
    for (const [name, value] of Object.entries(headers)) {
      const lower = name.toLowerCase().trim();
      if (!lower || BLOCKED_KEYS.has(lower)) {
        ctx.addIssue({
          code: "custom",
          message: `Invalid header name: ${name}`,
          path: [name]
        });
      }
      if (BLOCKED_HEADER_NAMES.has(lower)) {
        ctx.addIssue({
          code: "custom",
          message: `Header "${name}" is managed automatically and cannot be set in a blueprint`,
          path: [name]
        });
      }
      if (/[\r\n]/.test(name) || /[\r\n]/.test(value)) {
        ctx.addIssue({
          code: "custom",
          message: `Header "${name}" must not contain newline characters`,
          path: [name]
        });
      }
    }
  });

const safeQueryRecordSchema = z
  .record(z.string(), z.string())
  .default({})
  .superRefine((query, ctx) => {
    for (const key of Object.keys(query)) {
      if (!key.trim() || BLOCKED_KEYS.has(key)) {
        ctx.addIssue({
          code: "custom",
          message: `Invalid query parameter name: ${key}`,
          path: [key]
        });
      }
    }
  });

export const connectorRequestTemplateSchema = z.object({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).default("GET"),
  url: z
    .string()
    .trim()
    .min(1, "Request URL is required")
    .max(2000)
    .superRefine((url, ctx) => {
      const check = validateConnectorTemplateUrl(url);
      if (!check.valid) {
        ctx.addIssue({ code: "custom", message: check.message });
      }
    }),
  headers: safeHeaderRecordSchema,
  query: safeQueryRecordSchema,
  bodyEncoding: z.enum(["json", "form_urlencoded"]).default("json").optional(),
  bodyTemplate: z.unknown().optional()
});

const validateUniqueInputFieldKeys = (bp, ctx) => {
  if (!Array.isArray(bp.inputFields)) return;
  const seen = new Set();
  for (const field of bp.inputFields) {
    if (seen.has(field.key)) {
      ctx.addIssue({
        code: "custom",
        message: `Duplicate input field key: ${field.key}`,
        path: ["inputFields"]
      });
    }
    seen.add(field.key);
  }
};

const connectorBlueprintBaseSchema = z.object({
  slug: z
    .string()
    .trim()
    .regex(
      /^[a-z0-9][a-z0-9_-]{1,63}$/,
      "Slug must be lowercase letters, numbers, hyphens, or underscores (2-64 chars)"
    ),
  name: z.string().trim().min(2, "Connector name must be at least 2 characters").max(100),
  description: z.string().trim().max(400).default(""),
  category: z.enum(["action", "trigger"]).default("action"),
  authType: z
    .enum(["none", "api_key", "bearer", "http_basic", "oauth2"])
    .default("none"),
  isActive: z.boolean().default(true),
  inputFields: z.array(connectorInputFieldSchema).max(30).default([]),
  requestTemplate: connectorRequestTemplateSchema,
  responseTransform: z.enum(["json", "sheets_matrix_to_objects"]).default("json")
});

export const connectorBlueprintSchema = connectorBlueprintBaseSchema.superRefine(
  validateUniqueInputFieldKeys
);

export const connectorBlueprintUpdateSchema = connectorBlueprintBaseSchema
  .partial()
  .superRefine(validateUniqueInputFieldKeys)
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided to update"
  });

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const actionConnectorConfigSchema = z.object({
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9_-]{1,63}$/, "Invalid connector slug"),
  credentialId: z
    .string()
    .regex(UUID_PATTERN, "Invalid credential ID format")
    .optional(),
  config: z.record(z.string(), z.unknown()).default({}),
  timeoutMs: z.number().int().min(500).max(15000).default(10000)
});
