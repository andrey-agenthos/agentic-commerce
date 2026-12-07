import { fanOutEvent, type ConsumerDefinition } from '@commerce/events';

/**
 * F04 §8.9: the `webhooks` consumer. Every event reaches it; it creates one delivery per matching
 * endpoint. The dispatcher (`WorkerService`) sends them.
 */
export const webhookConsumer: ConsumerDefinition = {
  key: 'webhooks',
  types: '*',
  handle: async (envelope) => {
    await fanOutEvent(envelope);
  },
};
