const BLOCKED_LITERAL_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.internal"
]);

const MARKDOWN_LINK_PATTERN = /\[[^\]]*\]\([^)]*\)/;
const ANGLE_BRACKET_URL_PATTERN = /^<\s*https?:\/\//i;
const PLACEHOLDER_PATTERN = /\{\{\s*([^{}]+?)\s*\}\}/g;

const isPrivateIpv4Literal = (hostname) => {
  const parts = hostname.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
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

export const CONNECTOR_TEMPLATES = [
  {
    id: "telegram-send-message",
    slug: "telegram-send-message",
    name: "Telegram – Send Message",
    badge: "Telegram",
    description: "Posts a message to a Telegram channel, group, or user via the Bot API.",
    category: "action",
    authType: "none",
    isActive: true,
    vaultKey: "token",
    vaultKeys: ["token"],
    recommendedProvider: "http_bearer",
    vaultSample: { token: "" },
    setupGuide: {
      title: "Where to get your Telegram Bot Token",
      portalLabel: "Telegram @BotFather",
      steps: [
        "Open Telegram and message @BotFather, then send /newbot and follow the prompts.",
        "Copy the HTTP API token (format: 123456789:ABCdef... — do NOT include the leading \"bot\" prefix).",
        "Add your bot to the target channel or group and grant it Admin permission to post messages.",
        "Store the token in Vault under key \"token\"."
      ],
      permissions: "Bot must be added as an Admin with 'Post Messages' permission in channels.",
      tokenFormat: "Digits, colon, and token characters (e.g. 123456789:AAH...). No leading 'bot' prefix.",
      securityReminder:
        "If a test token was ever pasted into chat, screenshots, or git, run /revoke in @BotFather and update Vault immediately."
    },
    inputFields: [
      {
        key: "chatId",
        label: "Chat ID",
        type: "string",
        required: true,
        placeholder: "@my_channel or -1001234567890"
      },
      {
        key: "text",
        label: "Message Text",
        type: "string",
        required: true,
        placeholder: "Hello from Orkiva!"
      },
      {
        key: "parseMode",
        label: "Parse Mode",
        type: "string",
        required: false,
        defaultValue: "HTML",
        placeholder: "HTML"
      }
    ],
    requestTemplate: {
      method: "POST",
      url: "https://api.telegram.org/bot{{vault.token}}/sendMessage",
      headers: {
        "Content-Type": "application/json"
      },
      query: {},
      bodyTemplate: {
        chat_id: "{{config.chatId}}",
        text: "{{config.text}}",
        parse_mode: "{{config.parseMode}}"
      }
    },
    responseTransform: "json"
  },
  {
    id: "whatsapp-send-message",
    slug: "whatsapp-send-message",
    name: "WhatsApp – Send Message",
    badge: "WhatsApp",
    description: "Sends a text message using the Meta WhatsApp Cloud API.",
    category: "action",
    authType: "bearer",
    isActive: true,
    vaultKey: "accessToken",
    vaultKeys: ["accessToken"],
    recommendedProvider: "http_bearer",
    vaultSample: { accessToken: "" },
    setupGuide: {
      title: "Where to get your WhatsApp Cloud API Token",
      portalLabel: "Meta for Developers",
      steps: [
        "Go to developers.facebook.com -> My Apps -> Create App (Business) -> add WhatsApp.",
        "In WhatsApp -> API Setup, note your Phone Number ID (used in the step field).",
        "Create a permanent System User token in Business Settings (temporary 24h tokens expire).",
        "Store the token in Vault under key \"accessToken\"."
      ],
      permissions: "Token needs whatsapp_business_messaging and whatsapp_business_management scopes.",
      tokenFormat: "Meta System User access token (usually starts with EAA...).",
      securityReminder:
        "Never reuse temporary or leaked test tokens in production. Rotate System User tokens in Meta Business Settings if exposed."
    },
    inputFields: [
      {
        key: "phoneNumberId",
        label: "Phone Number ID",
        type: "string",
        required: true,
        placeholder: "102938475610293"
      },
      {
        key: "to",
        label: "Recipient Phone (E.164)",
        type: "string",
        required: true,
        placeholder: "919876543210"
      },
      {
        key: "text",
        label: "Message Text",
        type: "string",
        required: true,
        placeholder: "Hello from Orkiva!"
      }
    ],
    requestTemplate: {
      method: "POST",
      url: "https://graph.facebook.com/v21.0/{{config.phoneNumberId}}/messages",
      headers: {
        "Content-Type": "application/json"
      },
      query: {},
      bodyTemplate: {
        messaging_product: "whatsapp",
        to: "{{config.to}}",
        type: "text",
        text: {
          body: "{{config.text}}"
        }
      }
    },
    responseTransform: "json"
  },
  {
    id: "discord-send-message",
    slug: "discord-send-message",
    name: "Discord – Send Webhook Message",
    badge: "Discord",
    description: "Posts a message to a Discord channel using an Incoming Webhook.",
    category: "action",
    authType: "none",
    isActive: true,
    vaultKey: "token",
    vaultKeys: ["webhookId", "token"],
    recommendedProvider: "webhook",
    vaultSample: { webhookId: "", token: "" },
    setupGuide: {
      title: "Where to get your Discord Webhook ID & Token",
      portalLabel: "Discord Channel Settings",
      steps: [
        "Open your Discord channel -> Edit Channel -> Integrations -> Webhooks -> New Webhook.",
        "Click Copy Webhook URL (format: https://discord.com/api/webhooks/<webhookId>/<token>).",
        "Split the last two path segments and save them in Vault as \"webhookId\" and \"token\".",
        "Avoid pasting the raw webhook URL directly into workflow step fields."
      ],
      permissions: "Requires the 'Manage Webhooks' permission in the target Discord channel.",
      tokenFormat: "webhookId is numeric; token is the long secret segment after the last '/'.",
      securityReminder:
        "Anyone with a Discord webhook token can post to your channel. Delete and recreate the webhook if it was exposed."
    },
    inputFields: [
      {
        key: "content",
        label: "Message Content",
        type: "string",
        required: true,
        placeholder: "Daily update from Orkiva!"
      },
      {
        key: "username",
        label: "Display Name (optional)",
        type: "string",
        required: false,
        defaultValue: "Orkiva Bot",
        placeholder: "Orkiva Bot"
      }
    ],
    requestTemplate: {
      method: "POST",
      url: "https://discord.com/api/webhooks/{{vault.webhookId}}/{{vault.token}}",
      headers: {
        "Content-Type": "application/json"
      },
      query: {},
      bodyTemplate: {
        content: "{{config.content}}",
        username: "{{config.username}}"
      }
    },
    responseTransform: "json"
  },
  {
    id: "slack-send-message",
    slug: "slack-send-message",
    name: "Slack – Send Message",
    badge: "Slack",
    description: "Posts a message to a Slack channel using an Incoming Webhook.",
    category: "action",
    authType: "none",
    isActive: true,
    vaultKey: "token",
    vaultKeys: ["token"],
    recommendedProvider: "webhook",
    vaultSample: { token: "" },
    setupGuide: {
      title: "Where to get your Slack Incoming Webhook Secret",
      portalLabel: "Slack API Apps",
      steps: [
        "Go to api.slack.com/apps -> Create New App -> From scratch.",
        "Enable Incoming Webhooks, click 'Add New Webhook to Workspace', and choose a channel.",
        "From the generated URL (https://hooks.slack.com/services/T.../B.../XXX), copy ONLY the path after '/services/'.",
        "Store that path in Vault under key \"token\" (e.g. T00000000/B00000000/XXXXXXXX)."
      ],
      permissions: "Workspace admin approval may be required to install Incoming Webhooks.",
      tokenFormat: "Three slash-separated segments (T.../B.../secret), without the leading https://hooks.slack.com/services/ prefix.",
      securityReminder:
        "If your Slack webhook URL was shared or committed, revoke it in Slack App Settings and generate a new one."
    },
    inputFields: [
      {
        key: "text",
        label: "Message Text",
        type: "string",
        required: true,
        placeholder: "Hello from Orkiva!"
      }
    ],
    requestTemplate: {
      method: "POST",
      url: "https://hooks.slack.com/services/{{vault.token}}",
      headers: {
        "Content-Type": "application/json"
      },
      query: {},
      bodyTemplate: {
        text: "{{config.text}}"
      }
    },
    responseTransform: "json"
  },
  {
    id: "generic-rest",
    slug: "custom_rest_action",
    name: "Generic REST API",
    badge: "Custom REST",
    description: "Start from a clean HTTP request blueprint for any external REST API.",
    category: "action",
    authType: "bearer",
    isActive: true,
    vaultKey: "token",
    vaultKeys: ["token"],
    recommendedProvider: "http_bearer",
    vaultSample: { token: "" },
    setupGuide: {
      title: "Configuring a Generic REST API Connector",
      portalLabel: "Your API Provider Docs",
      steps: [
        "Copy the HTTPS endpoint URL from your provider's API documentation (plain URL only, no Markdown links).",
        "Use {{config.<fieldKey>}} for user-editable fields and {{vault.<key>}} if a secret belongs in the URL.",
        "Select API Key, Bearer Token, or OAuth2 auth so Orkiva injects the encrypted Vault credential automatically.",
        "Use 'Validate URL' before saving to catch formatting or placeholder mistakes."
      ],
      permissions: "Grant the API token only the minimum scopes required by this endpoint.",
      tokenFormat: "Bearer expects { \"token\": \"...\" }; API Key expects { \"apiKey\": \"...\" }; OAuth2 expects { \"accessToken\": \"...\" }.",
      securityReminder:
        "Always store API keys and tokens in the Credentials Vault—never hardcode them in URLs, headers, or body JSON."
    },
    inputFields: [
      {
        key: "resourceId",
        label: "Resource ID",
        type: "string",
        required: true,
        placeholder: "12345"
      }
    ],
    requestTemplate: {
      method: "POST",
      url: "https://api.example.com/v1/resources/{{config.resourceId}}",
      headers: {
        "Content-Type": "application/json"
      },
      query: {},
      bodyTemplate: {
        id: "{{config.resourceId}}"
      }
    },
    responseTransform: "json"
  }
];

export const getConnectorTemplateBySlug = (slug) =>
  CONNECTOR_TEMPLATES.find((tpl) => tpl.slug === slug || tpl.id === slug) || null;

export const templateToConnectorForm = (template) => ({
  name: template.name || "",
  slug: template.slug || "",
  description: template.description || "",
  category: template.category || "action",
  authType: template.authType || "none",
  isActive: template.isActive !== false,
  inputFields: Array.isArray(template.inputFields)
    ? template.inputFields.map((f) => ({
        key: f.key || "",
        label: f.label || "",
        type: f.type === "text" ? "string" : f.type || "string",
        required: Boolean(f.required),
        defaultValue: f.defaultValue ?? "",
        placeholder: f.placeholder || ""
      }))
    : [],
  method: template.requestTemplate?.method || "GET",
  url: template.requestTemplate?.url || "",
  headers: Object.entries(template.requestTemplate?.headers || {}).map(
    ([key, value]) => ({ key, value: value == null ? "" : String(value) })
  ),
  query: Object.entries(template.requestTemplate?.query || {}).map(
    ([key, value]) => ({ key, value: value == null ? "" : String(value) })
  ),
  bodyTemplate:
    template.requestTemplate?.bodyTemplate !== undefined
      ? JSON.stringify(template.requestTemplate.bodyTemplate, null, 2)
      : "",
  responseTransform: template.responseTransform || "json"
});

const collectPlaceholderRefs = (value, out = { vault: new Set(), config: new Set() }) => {
  if (typeof value === "string") {
    let match;
    PLACEHOLDER_PATTERN.lastIndex = 0;
    while ((match = PLACEHOLDER_PATTERN.exec(value)) !== null) {
      const path = match[1].trim();
      if (path.startsWith("vault.")) {
        out.vault.add(path.slice("vault.".length));
      } else if (path.startsWith("config.")) {
        out.config.add(path.slice("config.".length));
      }
    }
  } else if (Array.isArray(value)) {
    value.forEach((item) => collectPlaceholderRefs(item, out));
  } else if (value && typeof value === "object") {
    Object.values(value).forEach((v) => collectPlaceholderRefs(v, out));
  }
  return out;
};

export const validateConnectorUrlDraft = ({
  url = "",
  authType = "none",
  headers = [],
  query = [],
  bodyTemplate = "",
  inputFields = [],
  expectedVaultKeys = []
} = {}) => {
  const errors = [];
  const warnings = [];
  const trimmed = String(url ?? "").trim();

  if (!trimmed) {
    errors.push("Request URL is required.");
  } else {
    if (MARKDOWN_LINK_PATTERN.test(trimmed) || ANGLE_BRACKET_URL_PATTERN.test(trimmed)) {
      errors.push(
        "Markdown link syntax detected (e.g. [url](url) or <url>). Paste a plain HTTPS URL only."
      );
    }

    if (!/^https?:\/\//i.test(trimmed)) {
      errors.push("Request URL must start with https:// or http://.");
    }

    const openCount = (trimmed.match(/\{\{/g) || []).length;
    const closeCount = (trimmed.match(/\}\}/g) || []).length;
    if (openCount !== closeCount) {
      errors.push("Request URL has unmatched template braces ({{ or }}).");
    }

    if (/^https?:\/\//i.test(trimmed) && openCount === closeCount) {
      const probeUrl = trimmed.replace(/\{\{[^{}]+\}\}/g, "placeholder");
      try {
        const parsed = new URL(probeUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          errors.push("Only http:// and https:// URLs are allowed.");
        }
        const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
        if (
          BLOCKED_LITERAL_HOSTS.has(host) ||
          host.endsWith(".localhost") ||
          host.endsWith(".internal") ||
          isPrivateIpv4Literal(host)
        ) {
          errors.push(`Blocked internal or metadata host in URL: ${host}`);
        }
        if (parsed.protocol === "http:") {
          warnings.push("Using http:// instead of https:// is insecure for API credentials.");
        }
      } catch {
        errors.push("Request URL is not a valid URL format.");
      }
    }
  }

  const allValues = [
    trimmed,
    ...(Array.isArray(headers) ? headers.map((h) => h?.value ?? "") : []),
    ...(Array.isArray(query) ? query.map((q) => q?.value ?? "") : []),
    typeof bodyTemplate === "string" ? bodyTemplate : JSON.stringify(bodyTemplate || "")
  ];

  const refs = collectPlaceholderRefs(allValues);
  const vaultKeys = Array.from(refs.vault);
  const configKeys = Array.from(refs.config);

  const hasVaultPlaceholder = vaultKeys.length > 0;
  const hasConfigPlaceholder = configKeys.length > 0;

  if (expectedVaultKeys.length > 0 && !hasVaultPlaceholder && authType === "none") {
    warnings.push(
      `Expected Vault placeholder(s) (${expectedVaultKeys
        .map((k) => `{{vault.${k}}}`)
        .join(", ")}) not found in the URL or template.`
    );
  } else if (authType === "none" && !hasVaultPlaceholder) {
    warnings.push(
      "No {{vault.*}} placeholder found. If this endpoint needs a token in the URL, add {{vault.token}}."
    );
  }

  if (expectedVaultKeys.length > 0 && hasVaultPlaceholder) {
    for (const key of expectedVaultKeys) {
      if (!refs.vault.has(key)) {
        warnings.push(`Expected placeholder {{vault.${key}}} is missing from this template.`);
      }
    }
  }

  if (Array.isArray(inputFields) && inputFields.length > 0 && !hasConfigPlaceholder) {
    warnings.push(
      "Input fields are defined, but no {{config.*}} placeholder is used in the URL, query, headers, or body."
    );
  }

  if (!hasConfigPlaceholder && (!Array.isArray(inputFields) || inputFields.length === 0)) {
    warnings.push(
      "No {{config.*}} placeholders used yet. Add input fields if users should customize this request."
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    placeholders: {
      vault: vaultKeys,
      config: configKeys
    }
  };
};

export const scrubSecretsFromPreview = (value, secrets = []) => {
  const secretList = Array.from(
    new Set(
      (Array.isArray(secrets) ? secrets : [secrets])
        .flatMap((s) => {
          if (typeof s !== "string") return [];
          const trimmed = s.trim();
          if (!trimmed) return [];
          return [trimmed, encodeURIComponent(trimmed)];
        })
        .sort((a, b) => b.length - a.length)
    )
  );

  const scrubText = (text) => {
    let out = String(text);
    for (const secret of secretList) {
      out = out.split(secret).join("[REDACTED]");
    }
    return out;
  };

  if (typeof value === "string") {
    return scrubText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubSecretsFromPreview(item, secretList));
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = scrubSecretsFromPreview(v, secretList);
    }
    return out;
  }
  return value;
};
