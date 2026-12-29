import Redis from "ioredis";
import { env } from "./env.js";
import { logger } from "./logger.js";

let client = null;

export const getRedisClient = async () => {
  if (!client) {
    client = new Redis({
      host: env.redisHost,
      port: env.redisPort,
      lazyConnect: true,
      maxRetriesPerRequest: 2
    });

    client.on("error", (err) => {
      logger.error({ err: err?.message || String(err) }, "Redis client error");
    });
  }

  if (client.status === "wait") {
    await client.connect();
  }

  return client;
};

export const closeRedisClient = async () => {
  if (!client) {
    return;
  }

  const active = client;
  client = null;

  try {
    if (active.status === "ready" || active.status === "connecting") {
      await active.quit();
    } else {
      active.disconnect();
    }
  } catch {
    active.disconnect();
  }
};
