import type { ConsumerKey, EventEnvelope } from '@commerce/contracts';

/** What the relay needs of the bus: hand one envelope to one consumer's queue. */
export type EventBus = {
  publish: (consumer: ConsumerKey, envelope: EventEnvelope) => Promise<void>;
};

/** Which events a consumer receives: the listed types, or all of them. */
export type ConsumerSubscription = { key: ConsumerKey; types: readonly string[] | '*' };

export function subscribes(subscription: ConsumerSubscription, type: string): boolean {
  return subscription.types === '*' || subscription.types.includes(type);
}

/** The queue a consumer reads (BullMQ queue names cannot contain ':'). */
export function queueName(consumer: ConsumerKey): string {
  return `events.${consumer}`;
}
