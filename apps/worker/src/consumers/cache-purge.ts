import { BatchingCachePurger, cachePurgeConsumer, NoopCachePurger } from '@commerce/events';

/**
 * F04.15 §8.16: events purge the Storefront cache by surrogate tag, gathered for 1 s and sent in
 * calls of at most 100 tags. No CDN adapter is configured yet, so the purges go nowhere; the CDN
 * adapter (deployment) replaces `NoopCachePurger`.
 */
export const storefrontCachePurgeConsumer = cachePurgeConsumer(
  new BatchingCachePurger(new NoopCachePurger()),
);
