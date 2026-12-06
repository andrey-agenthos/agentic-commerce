import type { ConsumerDefinition } from '@commerce/events';
import { catalogMembershipConsumer } from './categories.js';
import { collectionMembershipConsumer } from './collections.js';

/**
 * Every event consumer the worker runs. A module adds its own here (one line, additive):
 *
 *   import { webhookConsumer } from './webhooks.js';
 *   export const consumers: ConsumerDefinition[] = [webhookConsumer];
 *
 * The relay publishes each event to the queue of every consumer subscribed to its type.
 */
export const consumers: ConsumerDefinition[] = [
  catalogMembershipConsumer,
  collectionMembershipConsumer,
];
