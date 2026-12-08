import type { ConsumerKey, EventEnvelope } from '@commerce/contracts';

/** What the relay needs of the bus: hand one envelope to one consumer's queue. */
export type EventBus = {
  /** `jobId` defaults to the event id; a replay (F04.23) passes its own so the event runs again. */
  publish: (
    consumer: ConsumerKey,
    envelope: EventEnvelope,
    options?: { jobId?: string },
  ) => Promise<void>;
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
