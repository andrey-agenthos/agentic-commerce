import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RedisAbuseStore } from '../src/identity/redis-abuse-store.js';

describe('RedisAbuseStore', () => {
  let container: StartedRedisContainer;
  let redis: Redis;
  beforeAll(async () => {
    container = await new RedisContainer('redis:7-alpine').start();
    redis = new Redis(container.getConnectionUrl());
  }, 120_000);
  afterAll(async () => {
    await redis.quit();
    await container.stop();
  });

  it('keeps a sliding window shared by every instance and does not count refusals', async () => {
    const a = new RedisAbuseStore(redis, 't1:');
    const b = new RedisAbuseStore(redis, 't1:');
    expect((await a.consume('k', 60, 2)).allowed).toBe(true);
    expect((await b.consume('k', 60, 2)).allowed).toBe(true);
    const refused = await a.consume('k', 60, 2);
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBeGreaterThan(0);
    expect(refused.retryAfterSeconds).toBeLessThanOrEqual(60);
    expect(await redis.zcard('t1:k')).toBe(2);
  });

  it('lets attempts through again once the window has passed', async () => {
    const store = new RedisAbuseStore(redis, 't2:');
    expect((await store.consume('k', 1, 1)).allowed).toBe(true);
    expect((await store.consume('k', 1, 1)).allowed).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect((await store.consume('k', 1, 1)).allowed).toBe(true);
  });

  it('counts distinct members and keeps flags', async () => {
    const store = new RedisAbuseStore(redis, 't3:');
    await store.addDistinct('d', 'a', 600);
    await store.addDistinct('d', 'a', 600);
    expect(await store.addDistinct('d', 'b', 600)).toBe(2);
    expect(await store.hasFlag('f')).toBe(false);
    await store.setFlag('f', 60);
    expect(await store.hasFlag('f')).toBe(true);
    expect(await redis.ttl('t3:f')).toBeGreaterThan(0);
  });
});
