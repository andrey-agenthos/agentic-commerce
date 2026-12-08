import type { ConsumerKey, EventEnvelope } from '@commerce/contracts';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { queueName, type EventBus } from './bus.js';

/** Processing attempts before a consumer parks an event (BR-F04-83). */
export const EVENT_ATTEMPTS = 10;

/** How long a finished job stays: the window in which a re-published event is still dropped. */
const KEEP_COMPLETED_SECONDS = 24 * 60 * 60;
/** Failed jobs are the consumer's dead-letter list (BR-F04-83); the event explorer reads them. */
const KEEP_FAILED_SECONDS = 30 * 24 * 60 * 60;

/**
 * The bus on BullMQ (04 §5.2): one queue per consumer, `events.<key>`. The job id is the event
 * id, so publishing the same event twice leaves one job.
 */
export class BullMqBus implements EventBus {
  readonly #queues = new Map<ConsumerKey, Queue>();
  readonly #attempts: number;

  /** `attempts` is the processing attempts before an event is parked (BR-F04-83: 10). */
  constructor(
    private readonly connection: Redis,
    options: { attempts?: number } = {},
  ) {
    this.#attempts = options.attempts ?? EVENT_ATTEMPTS;
  }

  #queue(consumer: ConsumerKey): Queue {
    let queue = this.#queues.get(consumer);
    if (!queue) {
      queue = new Queue(queueName(consumer), { connection: this.connection });
      this.#queues.set(consumer, queue);
    }
    return queue;
  }

  async publish(
    consumer: ConsumerKey,
    envelope: EventEnvelope,
    options: { jobId?: string } = {},
  ): Promise<void> {
    await this.#queue(consumer).add(envelope.type, envelope, {
      jobId: options.jobId ?? envelope.id,
      attempts: this.#attempts,
      backoff: { type: 'custom' },
      removeOnComplete: { age: KEEP_COMPLETED_SECONDS },
      removeOnFail: { age: KEEP_FAILED_SECONDS },
    });
  }

  async close(): Promise<void> {
    await Promise.all([...this.#queues.values()].map((queue) => queue.close()));
    this.#queues.clear();
  }
}
