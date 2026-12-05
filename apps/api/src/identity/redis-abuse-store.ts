import { randomUUID } from 'node:crypto';
import type { AbuseStore, ConsumeResult } from '@commerce/auth';
import type { Redis } from 'ioredis';

/** Sliding window log in a sorted set, on the Redis clock so every API instance agrees. */
const CONSUME_SCRIPT = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local window = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, now - window)
if redis.call('ZCARD', KEYS[1]) >= limit then
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  return {0, math.ceil((tonumber(oldest[2]) + window - now) / 1000)}
end
redis.call('ZADD', KEYS[1], now, now .. ':' .. ARGV[3])
redis.call('PEXPIRE', KEYS[1], window)
return {1, 0}
`;

const DISTINCT_SCRIPT = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local window = tonumber(ARGV[1])
redis.call('ZADD', KEYS[1], now, ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, now - window)
redis.call('PEXPIRE', KEYS[1], window)
return redis.call('ZCARD', KEYS[1])
`;

/** The abuse counters of F01.2 in Redis (04 §5.1: Redis holds rate-limit counters, never the truth). */
export class RedisAbuseStore implements AbuseStore {
  constructor(
    private readonly redis: Redis,
    private readonly prefix = 'abuse:',
  ) {}

  async consume(key: string, windowSeconds: number, limit: number): Promise<ConsumeResult> {
    const [allowed, retry] = (await this.redis.eval(
      CONSUME_SCRIPT,
      1,
      this.prefix + key,
      windowSeconds * 1000,
      limit,
      randomUUID(),
    )) as [number, number];
    return { allowed: allowed === 1, retryAfterSeconds: allowed === 1 ? 0 : Math.max(1, retry) };
  }

  async addDistinct(key: string, member: string, windowSeconds: number): Promise<number> {
    return (await this.redis.eval(
      DISTINCT_SCRIPT,
      1,
      this.prefix + key,
      windowSeconds * 1000,
      member,
    )) as number;
  }

  async setFlag(key: string, ttlSeconds: number): Promise<void> {
    await this.redis.set(this.prefix + key, '1', 'EX', ttlSeconds);
  }

  async hasFlag(key: string): Promise<boolean> {
    return (await this.redis.exists(this.prefix + key)) === 1;
  }
}
