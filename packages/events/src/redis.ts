import { Redis } from 'ioredis';

/** A connection BullMQ workers can use (they block, so retries per request must be off). */
export function createRedis(url: string): Redis {
  return new Redis(url, { maxRetriesPerRequest: null });
}
