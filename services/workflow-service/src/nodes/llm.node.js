import { z } from "zod";
import { interpolateTemplate } from "../engine/template-interpolator.js";
import { getDecryptedCredential } from "../credentials/credential-service.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const DEFAULT_MODELS = {
  mock: "mock-llm-v1",
  openai: "gpt-4o-mini",
  gemini: "gemini-2.5-flash",
  groq: "qwen/qwen3.8-27b"
};

const ALLOWED_PROVIDER_HOSTS = new Set([
  "api.openai.com",
  "api.groq.com",
  "generativelanguage.googleapis.com"
]);

export const OPENAI_COMPATIBLE_PROVIDERS = {
  openai: {
    label: "OpenAI",
    endpoint: "https://api.openai.com/v1/chat/completions"
  },
  groq: {
    label: "Groq",
    endpoint: "https://api.groq.com/openai/v1/chat/completions"
  }
};

const assertAllowedProviderUrl = (rawUrl) => {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:") {
    throw new Error("LLM provider requests must use HTTPS");
  }
  if (!ALLOWED_PROVIDER_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Blocked LLM provider host: ${parsed.hostname}`);
  }
  return parsed.toString();
};

export const scrubSecret = (message, secret) => {
  const text = String(message ?? "Unknown LLM error");
  if (!secret) {
    return text;
  }
  return text.split(secret).join("[REDACTED]");
};

const estimateTokens = (text) =>
  Math.max(1, Math.ceil((text || "").length / 4));

export const callOpenAICompatible = async ({
  provider,
  label,
  endpoint,
  apiKey,
  model,
  prompt,
  systemPrompt,
  temperature,
  maxTokens,
  timeoutMs
}) => {
  const url = assertAllowedProviderUrl(endpoint);
  const messages = [];
  if (systemPrompt) {
    messages.push({ role: "system", content: systemPrompt });
  }
  messages.push({ role: "user", content: prompt });

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      messages,
      temperature,
      max_tokens: maxTokens
    }),
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(
      `${label} request failed (${response.status}): ${scrubSecret(errText.slice(0, 300), apiKey)}`
    );
  }

  const data = await response.json();
  const choice = data?.choices?.[0];

  return {
    provider,
    model: data?.model || model,
    text: choice?.message?.content ?? "",
    finishReason: choice?.finish_reason ?? "stop",
    usage: {
      promptTokens: data?.usage?.prompt_tokens ?? null,
      completionTokens: data?.usage?.completion_tokens ?? null,
      totalTokens: data?.usage?.total_tokens ?? null
    }
  };
};

export const callGemini = async ({
  apiKey,
  model,
  prompt,
  systemPrompt,
  temperature,
  maxTokens,
  timeoutMs
}) => {
  const url = assertAllowedProviderUrl(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`
  );

  const payload = {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: {
      temperature,
      maxOutputTokens: maxTokens
    }
  };

  if (systemPrompt) {
    payload.systemInstruction = { parts: [{ text: systemPrompt }] };
  }

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey
    },
    body: JSON.stringify(payload),
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(
      `Gemini request failed (${response.status}): ${scrubSecret(errText.slice(0, 300), apiKey)}`
    );
  }

  const data = await response.json();
  const candidate = data?.candidates?.[0];
  const text = (candidate?.content?.parts ?? [])
    .map((p) => p?.text ?? "")
    .join("");

  return {
    provider: "gemini",
    model,
    text,
    finishReason: candidate?.finishReason ?? "STOP",
    usage: {
      promptTokens: data?.usageMetadata?.promptTokenCount ?? null,
      completionTokens: data?.usageMetadata?.candidatesTokenCount ?? null,
      totalTokens: data?.usageMetadata?.totalTokenCount ?? null
    }
  };
};

export const invokeLlmProvider = async ({
  provider = "mock",
  model,
  prompt,
  systemPrompt,
  credentialId,
  organizationId,
  temperature = 0.2,
  maxTokens = 512,
  timeoutMs = 15000
}) => {
  const resolvedModel = model || DEFAULT_MODELS[provider];

  if (provider === "mock") {
    const text = systemPrompt
      ? `[mock:${resolvedModel}] (${systemPrompt}) ${prompt}`
      : `[mock:${resolvedModel}] ${prompt}`;
    const promptTokens = estimateTokens(prompt);
    const completionTokens = estimateTokens(text);

    return {
      provider: "mock",
      model: resolvedModel,
      text,
      finishReason: "stop",
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens
      }
    };
  }

  if (!credentialId) {
    throw new Error(`credentialId is required for LLM provider "${provider}"`);
  }

  if (!organizationId) {
    throw new Error("Organization context is required to resolve LLM credential");
  }

  const credential = await getDecryptedCredential(credentialId, organizationId);
  const apiKey = credential.data?.apiKey ?? credential.data?.token;

  if (typeof apiKey !== "string" || !apiKey.trim()) {
    throw new Error(`Credential is missing apiKey/token for provider "${provider}"`);
  }

  try {
    const compatible = OPENAI_COMPATIBLE_PROVIDERS[provider];
    if (compatible) {
      return await callOpenAICompatible({
        provider,
        label: compatible.label,
        endpoint: compatible.endpoint,
        apiKey,
        model: resolvedModel,
        prompt,
        systemPrompt,
        temperature,
        maxTokens,
        timeoutMs
      });
    }

    return await callGemini({
      apiKey,
      model: resolvedModel,
      prompt,
      systemPrompt,
      temperature,
      maxTokens,
      timeoutMs
    });
  } catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new Error(`LLM request timed out after ${timeoutMs}ms`);
    }
    throw new Error(scrubSecret(error?.message || String(error), apiKey));
  }
};

export const llmNode = {
  type: "action.llm",
  category: "action",
  name: "AI / LLM Prompt",
  description: "Runs a prompt using OpenAI, Gemini, Groq, or deterministic mock provider",

  configSchema: z.object({
    provider: z.enum(["openai", "gemini", "groq", "mock"]).default("mock"),
    model: z.string().trim().min(1).max(100).optional(),
    prompt: z.string().trim().min(1).max(20000),
    systemPrompt: z.string().trim().min(1).max(5000).optional(),
    credentialId: z.string().regex(UUID_PATTERN, "Invalid credential ID format").optional(),
    temperature: z.number().min(0).max(2).default(0.2),
    maxTokens: z.number().int().min(1).max(4096).default(512),
    timeoutMs: z.number().int().min(500).max(30000).default(15000)
  }),

  async execute(config, context, runtime = {}) {
    const prompt = interpolateTemplate(config.prompt, context).trim();
    const systemPrompt = config.systemPrompt
      ? interpolateTemplate(config.systemPrompt, context).trim()
      : undefined;

    if (!prompt) {
      throw new Error("LLM prompt cannot be empty after interpolation");
    }

    return await invokeLlmProvider({
      provider: config.provider,
      model: config.model,
      prompt,
      systemPrompt,
      credentialId: config.credentialId,
      organizationId: runtime?.organizationId,
      temperature: config.temperature,
      maxTokens: config.maxTokens,
      timeoutMs: config.timeoutMs
    });
  }
};
