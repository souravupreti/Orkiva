// Estimated USD cost per 1,000,000 tokens (prompt / completion).
// Configurable via optional rate map argument; unknown/mock models safely default to 0.
export const DEFAULT_MODEL_RATES_USD_PER_1M = {
  "openai:gpt-4o-mini": { prompt: 0.15, completion: 0.6 },
  "openai:gpt-4o": { prompt: 2.5, completion: 10.0 },
  "gemini:gemini-2.5-flash": { prompt: 0.3, completion: 2.5 },
  "gemini:gemini-2.5-pro": { prompt: 1.25, completion: 10.0 },
  "groq:llama-3.3-70b-versatile": { prompt: 0.59, completion: 0.79 },
  "groq:qwen/qwen3.8-27b": { prompt: 0.29, completion: 0.59 },
  mock: { prompt: 0, completion: 0 }
};

const toSafeCount = (value) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;

const roundUsd = (value) => Number(value.toFixed(6));

export const estimateLlmCostUsd = (
  { provider, model, promptTokens = 0, completionTokens = 0 } = {},
  rates = DEFAULT_MODEL_RATES_USD_PER_1M
) => {
  const safePrompt = toSafeCount(promptTokens);
  const safeCompletion = toSafeCount(completionTokens);

  const exactKey =
    provider && model ? `${String(provider).toLowerCase()}:${String(model).toLowerCase()}` : null;
  const providerKey = provider ? String(provider).toLowerCase() : null;

  const rate =
    (exactKey && rates[exactKey]) ||
    (providerKey && rates[providerKey]) ||
    { prompt: 0, completion: 0 };

  const promptRate = toSafeCount(rate.prompt);
  const completionRate = toSafeCount(rate.completion);

  return roundUsd((safePrompt * promptRate + safeCompletion * completionRate) / 1_000_000);
};

export const aggregateExecutionTelemetry = (
  executionLogs,
  rates = DEFAULT_MODEL_RATES_USD_PER_1M
) => {
  const empty = {
    totalTokens: 0,
    promptTokens: 0,
    completionTokens: 0,
    estimatedCostUsd: 0,
    llmStepCount: 0
  };

  if (!Array.isArray(executionLogs) || executionLogs.length === 0) {
    return empty;
  }

  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let estimatedCostUsd = 0;
  let llmStepCount = 0;

  for (const log of executionLogs) {
    if (log?.nodeType !== "action.llm" || log?.status !== "SUCCESS" || !log?.output) {
      continue;
    }

    const usage = log.output.usage ?? {};
    const pTokens = toSafeCount(usage.promptTokens);
    const cTokens = toSafeCount(usage.completionTokens);
    const tTokens =
      typeof usage.totalTokens === "number" &&
      Number.isFinite(usage.totalTokens) &&
      usage.totalTokens >= 0
        ? usage.totalTokens
        : pTokens + cTokens;

    promptTokens += pTokens;
    completionTokens += cTokens;
    totalTokens += tTokens;
    estimatedCostUsd += estimateLlmCostUsd(
      {
        provider: log.output.provider,
        model: log.output.model,
        promptTokens: pTokens,
        completionTokens: cTokens
      },
      rates
    );
    llmStepCount++;
  }

  return {
    totalTokens,
    promptTokens,
    completionTokens,
    estimatedCostUsd: roundUsd(estimatedCostUsd),
    llmStepCount
  };
};
