import type { OrgActivityStore } from '@commerce/auth';
import type { Redis } from 'ioredis';

/** Last request per (session, organization) in Redis, shared by every API instance (§8.12 step 6). */
export class RedisOrgActivityStore implements OrgActivityStore {
  constructor(
    private readonly redis: Redis,
    private readonly prefix = 'orgact:',
  ) {}

  async lastActivity(sessionId: string, organizationId: string): Promise<Date | null> {
    try {
      const value = await this.redis.get(`${this.prefix}${sessionId}:${organizationId}`);
      return value === null ? null : new Date(Number(value));
    } catch {
      // A Redis outage must not sign everybody out of their organizations.
      return null;
    }
  }

  async touch(
    sessionId: string,
    organizationId: string,
    at: Date,
    ttlSeconds: number,
  ): Promise<void> {
    try {
      await this.redis.set(
        `${this.prefix}${sessionId}:${organizationId}`,
        String(at.getTime()),
        'EX',
        ttlSeconds,
      );
    } catch {
      // see lastActivity
    }
  }

  async claimOnce(key: string, ttlSeconds: number): Promise<boolean> {
    try {
      return (
        (await this.redis.set(`${this.prefix}once:${key}`, '1', 'EX', ttlSeconds, 'NX')) === 'OK'
      );
    } catch {
      return false;
    }
  }
}
