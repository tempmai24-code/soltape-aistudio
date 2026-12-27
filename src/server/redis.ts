import { createClient, type RedisClientType } from "redis";

export const CHANNELS = {
  journal: "soltape.journal",
  logs: "soltape.logs",
  events: "soltape.events",
} as const;

const PING_CACHE_MS = 15_000;

const cache = globalThis as unknown as {
  redisPub?: RedisClientType;
  redisReady?: Promise<RedisClientType | null>;
  redisPing?: { at: number; ok: boolean };
};

export function redisConfigured(): boolean {
  return resolvedRedisUrl() !== "";
}

function resolvedRedisUrl(): string {
  const fromEnv = process.env.REDIS_URL?.trim() || "";
  if (fromEnv !== "") return normalizeRedisUrl(fromEnv);
  if (process.env.NODE_ENV === "production" && (process.env.CURSOR_APP_ID?.trim() ?? "") !== "") {
    return "";
  }
  return "";
}

function normalizeRedisUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    if (parsed.hostname.endsWith(".upstash.io") && parsed.protocol === "redis:") {
      parsed.protocol = "rediss:";
    }
    return parsed.toString();
  } catch {
    return raw;
  }
}

function redactRedisError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/rediss?:\/\/\S+/gi, "[redis-url]");
}

export async function getRedis(): Promise<RedisClientType | null> {
  const url = resolvedRedisUrl();
  if (url === "") return null;
  cache.redisReady ??= connectRedis(url).catch((error: unknown) => {
    cache.redisReady = undefined;
    cache.redisPub = undefined;
    console.error("Redis connection failed:", redactRedisError(error));
    return null;
  });
  return cache.redisReady;
}

async function connectRedis(url: string): Promise<RedisClientType> {
  const client = createClient({
    url,
    disableClientInfo: true,
    socket: {
      connectTimeout: 5_000,
      reconnectStrategy: (retries) => (retries > 2 ? false : Math.min(200 * (retries + 1), 1_000)),
    },
  }) as RedisClientType;
  client.on("error", (err) => {
    console.error("Redis error:", redactRedisError(err));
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
    cache.redisPing = { at: Date.now(), ok: false };
    console.error("Redis publish failed:", redactRedisError(error));
  }
}

export async function redisPing(): Promise<boolean> {
  const cached = cache.redisPing;
  if (cached && Date.now() - cached.at < PING_CACHE_MS) return cached.ok;
  const client = await getRedis();
  if (!client) {
    cache.redisPing = { at: Date.now(), ok: false };
    return false;
  }
  try {
    const ok = (await client.ping()) === "PONG";
    cache.redisPing = { at: Date.now(), ok };
    return ok;
  } catch {
    cache.redisPing = { at: Date.now(), ok: false };
    return false;
  }
}

export async function closeRedis(): Promise<void> {
  if (cache.redisPub) {
    await cache.redisPub.quit().catch(() => undefined);
    cache.redisPub = undefined;
    cache.redisReady = undefined;
    cache.redisPing = undefined;
  }
}
