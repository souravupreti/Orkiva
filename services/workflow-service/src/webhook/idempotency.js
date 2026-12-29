import crypto from "node:crypto";

export const MAX_IDEMPOTENCY_KEY_LENGTH = 128;
export const IN_PROGRESS_MARKER = "IN_PROGRESS";

export const extractIdempotencyKey = (headers = {}) => {
  const primary = headers["idempotency-key"];
  const fallback = headers["x-idempotency-key"];
  const raw = primary !== undefined ? primary : fallback;

  if (raw === undefined) {
    return { present: false, valid: true, key: null };
  }

  if (typeof raw !== "string") {
    return {
      present: true,
      valid: false,
      error: "Idempotency-Key header must be a single string value"
    };
  }

  const trimmed = raw.trim();

  if (!trimmed) {
    return {
      present: true,
      valid: false,
      error: "Idempotency-Key header cannot be empty"
    };
  }

  if (trimmed.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    return {
      present: true,
      valid: false,
      error: `Idempotency-Key header must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`
    };
  }

  return { present: true, valid: true, key: trimmed };
};

export const buildIdempotencyRedisKey = (workflowId, rawKey) => {
  const hash = crypto.createHash("sha256").update(rawKey, "utf8").digest("hex");
  return `idemp:webhook:${workflowId}:${hash}`;
};

export const claimIdempotencyKey = async (redis, redisKey, ttlSeconds) => {
  const claimed = await redis.set(
    redisKey,
    IN_PROGRESS_MARKER,
    "EX",
    ttlSeconds,
    "NX"
  );

  if (claimed === "OK") {
    return { claimed: true, inProgress: false, record: null };
  }

  const existing = await redis.get(redisKey);

  if (!existing) {
    // Key expired/deleted between SET NX and GET; attempt one safe reclaim
    const reclaimed = await redis.set(
      redisKey,
      IN_PROGRESS_MARKER,
      "EX",
      ttlSeconds,
      "NX"
    );
    if (reclaimed === "OK") {
      return { claimed: true, inProgress: false, record: null };
    }
    return { claimed: false, inProgress: true, record: null };
  }

  if (existing === IN_PROGRESS_MARKER) {
    return { claimed: false, inProgress: true, record: null };
  }

  try {
    return { claimed: false, inProgress: false, record: JSON.parse(existing) };
  } catch {
    return { claimed: false, inProgress: true, record: null };
  }
};

export const finalizeIdempotencyKey = async (
  redis,
  redisKey,
  record,
  ttlSeconds
) => {
  await redis.set(redisKey, JSON.stringify(record), "EX", ttlSeconds);
};

export const releaseIdempotencyKey = async (redis, redisKey) => {
  await redis.del(redisKey);
};
