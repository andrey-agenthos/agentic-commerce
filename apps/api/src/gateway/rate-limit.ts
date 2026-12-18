import { ApiError, type Surface } from '@commerce/contracts';
import type { Redis } from 'ioredis';
import type { EntitlementReader, Principal, ResolvedEnvironment } from './ports.js';

/**
 * Rate limiting (F04 §8.4): token buckets in a low-latency KV store, one for requests and one for
 * query cost, keyed by credential. Limits come from the plan's entitlements (§14.2).
 */

export type TakeResult = {
  allowed: boolean;
  /** Whole tokens left. */
  remaining: number;
  /** Seconds until the bucket is full again. */
  resetSeconds: number;
  /** Seconds until `cost` tokens exist; 0 when allowed. */
  retryAfterSeconds: number;
};

/** The KV store behind the buckets. A negative `cost` gives tokens back (never above `burst`). */
export type RateLimitStore = {
  take(key: string, ratePerSecond: number, burst: number, cost: number): Promise<TakeResult>;
};

/** Cell-rate token bucket (8.4). One process only: tests and development. */
export class MemoryRateLimitStore implements RateLimitStore {
  readonly #buckets = new Map<string, { tokens: number; at: number }>();

  constructor(private readonly now: () => number = () => performance.now()) {}

  take(key: string, ratePerSecond: number, burst: number, cost: number): Promise<TakeResult> {
    const now = this.now();
    const state = this.#buckets.get(key) ?? { tokens: burst, at: now };
    const tokens = Math.min(
      burst,
      state.tokens + (Math.max(0, now - state.at) / 1000) * ratePerSecond,
    );
    if (tokens < cost) {
      return Promise.resolve({
        allowed: false,
        remaining: Math.floor(tokens),
        resetSeconds: Math.ceil((burst - tokens) / ratePerSecond),
        retryAfterSeconds: Math.ceil((cost - tokens) / ratePerSecond),
      });
    }
    const left = Math.min(burst, tokens - cost);
    this.#buckets.set(key, { tokens: left, at: now });
    return Promise.resolve({
      allowed: true,
      remaining: Math.floor(left),
      resetSeconds: Math.ceil((burst - left) / ratePerSecond),
      retryAfterSeconds: 0,
    });
  }
}

/** The bucket in one atomic step, on the Redis clock so every API instance agrees. */
const TAKE_SCRIPT = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local rate = tonumber(ARGV[1])
local burst = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])
local state = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(state[1])
local ts = tonumber(state[2])
if tokens == nil then tokens = burst; ts = now end
tokens = math.min(burst, tokens + math.max(0, now - ts) / 1000 * rate)
if tokens < cost then
  return {0, math.floor(tokens), math.ceil((burst - tokens) / rate), math.ceil((cost - tokens) / rate)}
end
tokens = math.min(burst, tokens - cost)
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'ts', tostring(now))
redis.call('PEXPIRE', KEYS[1], math.ceil((burst / rate + 1) * 1000))
return {1, math.floor(tokens), math.ceil((burst - tokens) / rate), 0}
`;

export class RedisRateLimitStore implements RateLimitStore {
  constructor(
    private readonly redis: Redis,
    private readonly prefix = 'rl:',
  ) {}

  async take(key: string, ratePerSecond: number, burst: number, cost: number): Promise<TakeResult> {
    const reply = (await this.redis.eval(
      TAKE_SCRIPT,
      1,
      this.prefix + key,
      ratePerSecond,
      burst,
      cost,
    )) as [number, number, number, number];
    return {
      allowed: reply[0] === 1,
      remaining: reply[1],
      resetSeconds: reply[2],
      retryAfterSeconds: reply[3],
    };
  }
}

/** Rate and burst of one bucket. */
export type Bucket = { rate: number; burst: number };

/** What the plan allows one credential (§14.2). */
export type ApiLimits = {
  requests: Bucket;
  /** Admin and Storefront only; the Org API has no cost bucket. */
  cost: Bucket | null;
  /** Storefront only: one bucket per client IP for uncached requests. */
  perIp: Bucket | null;
};

/** The Starter plan (§14.2): what an organization gets when its entitlements are unknown. */
export const STARTER_LIMITS = {
  adminRequests: { rate: 10, burst: 40 },
  adminCost: { rate: 200, burst: 2_000 },
  storefrontRate: 100,
  storefrontCostRate: 1_000,
  storefrontIp: { rate: 20, burst: 60 },
} as const;

/** Entitlement keys of §14.2 this slice reads. F03 owns their definitions. */
export const ENTITLEMENT_KEYS = {
  adminRate: 'api.admin.rate_per_second',
  adminBurst: 'api.admin.burst',
  adminCostRate: 'api.admin.cost_per_second',
  adminCostBurst: 'api.admin.cost_burst',
  storefrontRate: 'api.storefront.rate_per_second',
  storefrontCostRate: 'api.storefront.cost_per_second',
  storefrontIpRate: 'api.storefront.rate_per_ip_per_second',
  storefrontIpBurst: 'api.storefront.rate_per_ip_burst',
} as const;

/** Dashboard sessions get this many times the Admin plan rate (8.4). */
export const DASHBOARD_MULTIPLIER = 5;
/** Non-production environments get half the rate limits, never below Starter (14.2). */
export const NON_PRODUCTION_FACTOR = 0.5;
/** The §14.2 table gives no burst for Storefront request and cost buckets; these are the Admin ratios. */
const STOREFRONT_REQUEST_BURST_FACTOR = 4;
const STOREFRONT_COST_BURST_FACTOR = 10;
/** BR-F04-10b: burst of a key's own server rate, like the Storefront request bucket. */
const SERVER_BURST_FACTOR = STOREFRONT_REQUEST_BURST_FACTOR;

export type LimitKind = 'admin' | 'dashboard' | 'storefront' | 'org';

/** The bucket family a request belongs to: a dashboard session has its own, generous one (8.4). */
export function limitKind(surface: Surface, principal: Principal): LimitKind {
  if (surface === 'storefront') return 'storefront';
  if (principal.dashboardSession === true) return 'dashboard';
  return surface === 'org' ? 'org' : 'admin';
}

function scaled(bucket: Bucket, factor: number, floor: Bucket): Bucket {
  return {
    rate: Math.max(floor.rate, bucket.rate * factor),
    burst: Math.max(floor.burst, Math.ceil(bucket.burst * factor)),
  };
}

/** The limits of an organization for one kind of request, from its entitlements. */
export async function resolveLimits(
  entitlements: EntitlementReader,
  organizationId: string,
  kind: LimitKind,
  nonProduction: boolean,
): Promise<ApiLimits> {
  const read = async (key: string, fallback: number): Promise<number> => {
    const value = await entitlements.number(organizationId, key);
    return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
  };
  const S = STARTER_LIMITS;

  if (kind === 'storefront') {
    const rate = await read(ENTITLEMENT_KEYS.storefrontRate, S.storefrontRate);
    const costRate = await read(ENTITLEMENT_KEYS.storefrontCostRate, S.storefrontCostRate);
    const ip = {
      rate: await read(ENTITLEMENT_KEYS.storefrontIpRate, S.storefrontIp.rate),
      burst: await read(ENTITLEMENT_KEYS.storefrontIpBurst, S.storefrontIp.burst),
    };
    const starter: ApiLimits = {
      requests: {
        rate: S.storefrontRate,
        burst: S.storefrontRate * STOREFRONT_REQUEST_BURST_FACTOR,
      },
      cost: {
        rate: S.storefrontCostRate,
        burst: S.storefrontCostRate * STOREFRONT_COST_BURST_FACTOR,
      },
      perIp: S.storefrontIp,
    };
    const plan: ApiLimits = {
      requests: { rate, burst: rate * STOREFRONT_REQUEST_BURST_FACTOR },
      cost: { rate: costRate, burst: costRate * STOREFRONT_COST_BURST_FACTOR },
      perIp: ip,
    };
    return nonProduction ? halve(plan, starter) : plan;
  }

  const requests = {
    rate: await read(ENTITLEMENT_KEYS.adminRate, S.adminRequests.rate),
    burst: await read(ENTITLEMENT_KEYS.adminBurst, S.adminRequests.burst),
  };
  const cost = {
    rate: await read(ENTITLEMENT_KEYS.adminCostRate, S.adminCost.rate),
    burst: await read(ENTITLEMENT_KEYS.adminCostBurst, S.adminCost.burst),
  };
  const plan: ApiLimits = { requests, cost: kind === 'org' ? null : cost, perIp: null };
  const starter: ApiLimits = {
    requests: S.adminRequests,
    cost: kind === 'org' ? null : S.adminCost,
    perIp: null,
  };
  const limits = nonProduction ? halve(plan, starter) : plan;
  if (kind !== 'dashboard') return limits;
  const none = { rate: 0, burst: 0 };
  return {
    requests: scaled(limits.requests, DASHBOARD_MULTIPLIER, none),
    cost: limits.cost && scaled(limits.cost, DASHBOARD_MULTIPLIER, none),
    perIp: null,
  };
}

function halve(plan: ApiLimits, starter: ApiLimits): ApiLimits {
  return {
    requests: scaled(plan.requests, NON_PRODUCTION_FACTOR, starter.requests),
    cost: plan.cost && starter.cost && scaled(plan.cost, NON_PRODUCTION_FACTOR, starter.cost),
    perIp: plan.perIp && starter.perIp && scaled(plan.perIp, NON_PRODUCTION_FACTOR, starter.perIp),
  };
}

export type AdmitRequest = {
  surface: Surface;
  principal: Principal;
  environment: ResolvedEnvironment | null;
  ip: string;
  /** A storefront server's own call (BR-F04-10b): the server bucket replaces the per-IP one. */
  serverCall?: boolean;
};

/** One request's place in its buckets, kept to charge the cost and refund the difference later. */
export type Admission = {
  kind: LimitKind;
  limits: ApiLimits;
  /** `RateLimit-Policy`, fixed for the credential. */
  policy: string;
  /** The request bucket's state after this request: `RateLimit` is built from it. */
  requests: TakeResult;
  costKey: string | null;
  costRemaining: TakeResult | null;
};

function format(requests: TakeResult, cost: TakeResult | null): string {
  const parts = [`"requests";r=${requests.remaining};t=${requests.resetSeconds}`];
  if (cost) parts.push(`"cost";r=${cost.remaining};t=${cost.resetSeconds}`);
  return parts.join(', ');
}

/** Rate-limit response headers (8.4) for an admission, with the cost bucket's latest state. */
export function rateLimitHeaders(admission: Admission): Record<string, string> {
  return {
    'RateLimit-Policy': admission.policy,
    RateLimit: format(admission.requests, admission.costRemaining),
  };
}

function policyOf(limits: ApiLimits): string {
  const parts = [`"requests";q=${limits.requests.burst};w=1`];
  if (limits.cost) parts.push(`"cost";q=${limits.cost.burst};w=1`);
  return parts.join(', ');
}

/**
 * Takes tokens for a request. The store is the only state; a failing store never takes the API
 * down (Redis is not a source of truth, 04 §5.1), so the request is let through and logged.
 */
export class RateLimiter {
  constructor(
    private readonly store: RateLimitStore,
    private readonly entitlements: EntitlementReader,
    private readonly onStoreError: (error: unknown) => void = () => undefined,
  ) {}

  /** Charges the request bucket(s). Throws `RATE_LIMITED` (`details.bucket = "requests"`) when empty. */
  async admit(request: AdmitRequest): Promise<Admission | null> {
    try {
      const kind = limitKind(request.surface, request.principal);
      const environment = request.environment;
      const limits = await resolveLimits(
        this.entitlements,
        request.principal.organizationId,
        kind,
        environment !== null && environment.kind !== 'production',
      );
      const scope = environment?.id ?? request.principal.organizationId;
      const credential = `${request.principal.actor.type}:${request.principal.actor.id ?? '-'}`;
      const base = `${kind}:${scope}:${credential}`;

      let requests = await this.store.take(
        `${base}:requests`,
        limits.requests.rate,
        limits.requests.burst,
        1,
      );
      let denied: TakeResult | null = requests.allowed ? null : requests;
      if (limits.perIp) {
        const ip =
          request.serverCall === true
            ? await this.takeServer(`${base}:server`, request.principal, limits.requests)
            : await this.store.take(
                `storefront:${scope}:ip:${request.ip}`,
                limits.perIp.rate,
                limits.perIp.burst,
                1,
              );
        // The tighter of the two buckets is the one the client has to watch.
        if (!ip.allowed) denied ??= ip;
        if (!ip.allowed || ip.remaining < requests.remaining) requests = ip;
      }
      const admission: Admission = {
        kind,
        limits,
        policy: policyOf(limits),
        requests,
        costKey: limits.cost ? `${base}:cost` : null,
        costRemaining: null,
      };
      if (denied) throw rateLimited('requests', denied, admission);
      return admission;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      this.onStoreError(error);
      return null;
    }
  }

  /** BR-F04-10b: the key's own rate (burst 4×) or, unset, the plan's Storefront request bucket. */
  private takeServer(key: string, principal: Principal, plan: Bucket): Promise<TakeResult> {
    const rate = principal.serverRatePerSecond;
    return rate === undefined
      ? this.store.take(key, plan.rate, plan.burst, 1)
      : this.store.take(key, rate, rate * SERVER_BURST_FACTOR, 1);
  }

  /**
   * The per-IP bucket of a public operation (`ipRateLimitPerMinute`): one bucket per operation and
   * client IP, refilling evenly over the minute. Throws `RATE_LIMITED` (`details.bucket = "ip"`).
   * A failing store lets the request through, like `admit`.
   */
  async admitIp(operation: string, ip: string, perMinute: number): Promise<void> {
    try {
      const taken = await this.store.take(
        `public:${operation}:ip:${ip}`,
        perMinute / 60,
        perMinute,
        1,
      );
      if (taken.allowed) return;
      const retryAfter = Math.max(1, taken.retryAfterSeconds);
      throw new ApiError(
        { code: 'RATE_LIMITED', details: { bucket: 'ip', retry_after: retryAfter } },
        { headers: { 'Retry-After': String(retryAfter) } },
      );
    } catch (error) {
      if (error instanceof ApiError) throw error;
      this.onStoreError(error);
    }
  }

  /** Charges the estimated cost. Throws `RATE_LIMITED` (`details.bucket = "cost"`) when the bucket cannot pay. */
  async charge(admission: Admission, cost: number): Promise<void> {
    const { costKey, limits } = admission;
    if (costKey === null || limits.cost === null) return;
    try {
      // A request can never cost more than a full bucket holds; the surface maximum is lower anyway.
      const taken = await this.store.take(
        costKey,
        limits.cost.rate,
        limits.cost.burst,
        Math.min(cost, limits.cost.burst),
      );
      admission.costRemaining = taken;
      if (!taken.allowed) throw rateLimited('cost', taken, admission);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      this.onStoreError(error);
    }
  }

  /** Gives back `estimated − actual` once the real cost is known. */
  async refund(admission: Admission, amount: number): Promise<void> {
    const { costKey, limits } = admission;
    if (costKey === null || limits.cost === null || amount <= 0) return;
    try {
      admission.costRemaining = await this.store.take(
        costKey,
        limits.cost.rate,
        limits.cost.burst,
        -amount,
      );
    } catch (error) {
      this.onStoreError(error);
    }
  }
}

function rateLimited(
  bucket: 'requests' | 'cost',
  result: TakeResult,
  admission: Admission,
): ApiError {
  const retryAfter = Math.max(1, result.retryAfterSeconds);
  return new ApiError(
    { code: 'RATE_LIMITED', details: { bucket, retry_after: retryAfter } },
    {
      headers: {
        ...rateLimitHeaders({
          ...admission,
          requests: bucket === 'requests' ? result : admission.requests,
          costRemaining: bucket === 'cost' ? result : admission.costRemaining,
        }),
        'Retry-After': String(retryAfter),
      },
    },
  );
}
