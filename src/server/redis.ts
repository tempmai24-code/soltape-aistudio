import { createClient, type RedisClientType } from "redis";

export const CHANNELS = {
  journal: "soltape.journal",
  logs: "soltape.logs",
  events: "soltape.events",
} as const;

const redisUrl = process.env.REDIS_URL?.trim() || "";

const cache = globalThis as unknown as {
  redisPub?: RedisClientType;
  redisReady?: Promise<RedisClientType | null>;
};

export function redisConfigured(): boolean {
  return redisUrl !== "" || process.env.NODE_ENV !== "production";
}

function resolvedRedisUrl(): string {
  if (redisUrl !== "") return redisUrl;
  if (process.env.NODE_ENV === "production" && (process.env.CURSOR_APP_ID?.trim() ?? "") !== "") {
    return "";
  }
  return "redis://127.0.0.1:6379";
}

export async function getRedis(): Promise<RedisClientType | null> {
  const url = resolvedRedisUrl();
  if (url === "") return null;
  cache.redisReady ??= connectRedis(url).catch((error: unknown) => {
    cache.redisReady = undefined;
    console.error("Redis connection failed:", error instanceof Error ? error.message : error);
    return null;
  });
  return cache.redisReady;
}

async function connectRedis(url: string): Promise<RedisClientType> {
  const client = createClient({ url }) as RedisClientType;
  client.on("error", (err) => {
    console.error("Redis error:", err instanceof Error ? err.message : err);
  });
  await client.connect();
  cache.redisPub = client;
  return client;
}

export async function publish(channel: string, payload: unknown): Promise<void> {
  const client = await getRedis();
  if (!client) return;
  try {
    await client.publish(channel, JSON.stringify(payload));
  } catch (error) {
    console.error("Redis publish failed:", error instanceof Error ? error.message : error);
  }
}

export async function redisPing(): Promise<boolean> {
  const client = await getRedis();
  if (!client) return false;
  try {
    return (await client.ping()) === "PONG";
  } catch {
    return false;
  }
}

export async function closeRedis(): Promise<void> {
  if (cache.redisPub) {
    await cache.redisPub.quit().catch(() => undefined);
    cache.redisPub = undefined;
    cache.redisReady = undefined;
  }
}
