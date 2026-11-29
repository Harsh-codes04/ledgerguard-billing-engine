import { createClient } from "redis";

let client;
let connectPromise;

export class RedisUnavailableError extends Error {
  constructor(message = "Payment processing is temporarily unavailable. Configure Redis and retry.") {
    super(message);
    this.name = "RedisUnavailableError";
    this.statusCode = 503;
  }
}

export async function getRedisClient() {
  if (!process.env.REDIS_URL) {
    throw new RedisUnavailableError("Payment processing is not configured yet. Add REDIS_URL to the server environment.");
  }

  if (!client) {
    client = createClient({
      url: process.env.REDIS_URL,
      socket: { connectTimeout: 5000 },
    });
    client.on("error", (error) => {
      console.error("[Redis] Connection error:", error.message);
    });
  }

  if (!client.isReady) {
    if (!connectPromise) {
      connectPromise = client.connect()
        .catch((error) => {
          if (!client.isOpen) {
            client.destroy();
            client = undefined;
          }
          throw new RedisUnavailableError(`Redis connection failed: ${error.message}`);
        })
        .finally(() => {
          connectPromise = null;
        });
    }
    try {
      await connectPromise;
    } catch (error) {
      throw error instanceof RedisUnavailableError
        ? error
        : new RedisUnavailableError();
    }
  }

  return client;
}

export async function acquirePaymentLock(tenantId, invoiceId, token, ttlMs = 60_000) {
  const redis = await getRedisClient();
  const lockKey = `ledgerguard:payment:${tenantId}:${invoiceId}`;
  let acquired;
  try {
    acquired = await redis.set(lockKey, token, { NX: true, PX: ttlMs });
  } catch (error) {
    throw new RedisUnavailableError(`Redis payment lock failed: ${error.message}`);
  }
  if (acquired !== "OK") return null;

  return async function release() {
    try {
      await redis.sendCommand([
        "EVAL",
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        "1",
        lockKey,
        token,
      ]);
    } catch (error) {
      console.error("[Redis] Payment lock release failed:", error.message);
    }
  };
}

export async function closeRedisClient() {
  if (!client) return;
  const activeClient = client;
  client = undefined;
  connectPromise = null;
  if (activeClient.isOpen) {
    await activeClient.close();
  }
}
