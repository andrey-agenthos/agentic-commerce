import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRedis, scheduleJobs, startJobProcessor } from '../src/index.js';

let container: StartedRedisContainer;
let redis: Redis;

beforeAll(async () => {
  container = await new RedisContainer('redis:7-alpine').start();
  redis = createRedis(container.getConnectionUrl());
}, 120_000);

afterAll(async () => {
  redis.disconnect();
  await container.stop();
});

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe('scheduled jobs', () => {
  it('a schedule made by one process is run by the processor of another, repeatedly', async () => {
    let ticks = 0;
    const processor = startJobProcessor(
      'probe.tick',
      () => {
        ticks += 1;
        return Promise.resolve();
      },
      { connection: createRedis(container.getConnectionUrl()) },
    );
    const schedule = await scheduleJobs(redis, [{ name: 'probe.tick', everyMs: 100 }]);
    await until(() => ticks >= 3, 'three ticks');
    await schedule.stop();
    await processor.stop();
  });

  it('keeps one schedule when it is registered again, and survives a failing tick', async () => {
    const errors: unknown[] = [];
    let ticks = 0;
    const processor = startJobProcessor(
      'probe.flaky',
      () => {
        ticks += 1;
        return ticks === 1 ? Promise.reject(new Error('first tick fails')) : Promise.resolve();
      },
      { connection: createRedis(container.getConnectionUrl()), onError: (e) => errors.push(e) },
    );
    const first = await scheduleJobs(redis, [{ name: 'probe.flaky', everyMs: 100 }]);
    const second = await scheduleJobs(redis, [{ name: 'probe.flaky', everyMs: 100 }]);
    await until(() => ticks >= 3, 'ticks after a failure');
    expect(errors).toHaveLength(1);
    await Promise.all([first.stop(), second.stop()]);
    await processor.stop();
    expect(await redis.zcard('bull:jobs.probe.flaky:repeat')).toBe(1);
  });
});
