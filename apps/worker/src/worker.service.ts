import { eventRegistry, type EventRegistry } from '@commerce/contracts';
import {
  ensureAuditPartitions,
  ensurePriceHistoryPartitions,
  ensureSearchQueryLogPartitions,
  ensureStockMovementPartitions,
  ensureMcpToolCallPartitions,
  expireMcpSessions,
  purgeAuditLog,
  purgeExpiredIdempotency,
  verifyAuditChains,
} from '@commerce/db';
import {
  BullMqBus,
  createRedis,
  createSecretVault,
  DEVELOPMENT_WEBHOOK_SECRET_KEY,
  dispatchDue,
  expirePausedDeliveries,
  purgeRequestLogs,
  runConsumerReplays,
  runPendingReplayJobs,
  ensureEventPartitions,
  seedEventTypes,
  startConsumer,
  scheduleJobs,
  startRelay,
  type ConsumerDefinition,
  type RelayLoop,
  type RunningJobs,
  type RunningConsumer,
} from '@commerce/events';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import type { WorkerConfig } from './config.js';
import { purgeLayoutRevisions } from './layout-retention.js';
import { WORKER_CONFIG, WORKER_OPTIONS, type WorkerOptions } from './tokens.js';

const HOUR_MS = 60 * 60 * 1000;

/**
 * What the worker process does: seeds the event types, keeps the `domain_event` partitions
 * ahead, runs the outbox relay (F04 §8.8) and one BullMQ worker per consumer, and purges expired
 * idempotency records. Stopping it drains in that order's reverse.
 */
@Injectable()
export class WorkerService implements OnApplicationBootstrap, OnApplicationShutdown {
  readonly #log = new Logger('worker');
  #redis: Redis | undefined;
  #bus: BullMqBus | undefined;
  #relay: RelayLoop | undefined;
  #consumers: RunningConsumer[] = [];
  #jobs: RunningJobs | undefined;
  #maintenance: NodeJS.Timeout | undefined;
  #dispatcher: NodeJS.Timeout | undefined;
  #dispatching = false;
  #lastAuditJobs = 0;

  constructor(
    @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
    @Inject(WORKER_OPTIONS) private readonly options: WorkerOptions,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const registry: EventRegistry = this.options.events ?? eventRegistry;
    const consumers: readonly ConsumerDefinition[] = this.options.consumers;

    await seedEventTypes(registry);
    await ensureEventPartitions();
    await ensureMcpToolCallPartitions();
    await ensureAuditPartitions();
    await ensurePriceHistoryPartitions();
    await ensureStockMovementPartitions();
    await ensureSearchQueryLogPartitions();

    this.#redis = createRedis(this.config.redisUrl);
    this.#bus = new BullMqBus(
      this.#redis,
      this.options.attempts ? { attempts: this.options.attempts } : {},
    );
    const onError = (error: unknown) => {
      this.#log.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    };
    this.#consumers = consumers.map((definition) =>
      startConsumer(definition, {
        connection: this.#redis as Redis,
        onError,
        onParked: (envelope, error) => {
          this.#log.warn(
            `Parked ${envelope.id} (${envelope.type}) for ${definition.key}: ${String(error)}`,
          );
        },
        ...(this.options.backoffMs ? { backoffMs: this.options.backoffMs } : {}),
      }),
    );
    this.#relay = startRelay({
      bus: this.#bus,
      consumers,
      onError,
      ...(this.options.relayMinAgeMs === undefined ? {} : { minAgeMs: this.options.relayMinAgeMs }),
      ...(this.options.relayIdleDelayMs === undefined
        ? {}
        : { idleDelayMs: this.options.relayIdleDelayMs }),
    });

    this.#jobs = await scheduleJobs(this.#redis, this.options.jobs ?? []);

    const webhooks = this.options.webhooks ?? {};
    const interval = webhooks.intervalMs ?? 1000;
    if (interval > 0) {
      const vault =
        webhooks.vault ??
        createSecretVault(process.env['WEBHOOK_SECRET_KEY'] ?? DEVELOPMENT_WEBHOOK_SECRET_KEY);
      this.#dispatcher = setInterval(() => {
        if (this.#dispatching) return;
        this.#dispatching = true;
        void (async () => {
          await runPendingReplayJobs();
          // F04.23: consumers being replayed get their next batch of events.
          if (this.#bus) await runConsumerReplays({ bus: this.#bus, consumers });
          await dispatchDue({
            vault,
            onError,
            ...(webhooks.send ? { send: webhooks.send } : {}),
            ...(webhooks.resolve ? { resolve: webhooks.resolve } : {}),
            ...(webhooks.notifier ? { notifier: webhooks.notifier } : {}),
          });
        })()
          .catch(onError)
          .finally(() => {
            this.#dispatching = false;
          });
      }, interval);
      this.#dispatcher.unref();
    }

    this.#maintenance = setInterval(() => {
      void this.runMaintenance().catch(onError);
    }, this.options.maintenanceIntervalMs ?? HOUR_MS);
    this.#maintenance.unref();
  }

  /** Partitions ahead and the idempotency purge. Also called hourly. */
  async runMaintenance(): Promise<{ partitions: number; purged: number; expiredSessions: number }> {
    const partitions = (await ensureEventPartitions()).length;
    await ensureMcpToolCallPartitions();
    await ensureAuditPartitions();
    await ensurePriceHistoryPartitions();
    await ensureStockMovementPartitions();
    await ensureSearchQueryLogPartitions();
    const purged = await purgeExpiredIdempotency();
    await expirePausedDeliveries();
    const expiredSessions = await expireMcpSessions();
    // F27.4 BR-F27-22: layout revisions past retention.
    await purgeLayoutRevisions();
    // F04.23: request logs past their retention.
    await purgeRequestLogs();
    await this.runAuditJobs();
    return { partitions, purged, expiredSessions };
  }

  /**
   * BR-F02-93 retention purge and BR-F02-92 hash-chain verification, once a day however often
   * maintenance runs. Returns what it did, or null when it was not due.
   */
  async runAuditJobs(
    force = false,
  ): Promise<{ deleted: number; chains: number; broken: number } | null> {
    const now = Date.now();
    if (!force && now - this.#lastAuditJobs < 24 * HOUR_MS) return null;
    this.#lastAuditJobs = now;
    const retentionDaysFor = this.options.auditRetentionDays ?? (() => 365);
    const purged = await purgeAuditLog(retentionDaysFor);
    const verified = await verifyAuditChains({
      retentionDaysFor,
      onBroken: (broken) => {
        this.#log.error(
          `Audit chain broken: organization ${broken.organizationId}, ${broken.region} ${broken.month}, entry ${broken.brokenAt} (${broken.reason})`,
        );
        return this.options.onAuditChainBroken?.(broken);
      },
    });
    return { deleted: purged.deleted, chains: verified.chains, broken: verified.broken.length };
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.#maintenance) clearInterval(this.#maintenance);
    if (this.#dispatcher) clearInterval(this.#dispatcher);
    await this.#relay?.stop();
    await this.#jobs?.stop();
    await Promise.all(this.#consumers.map((consumer) => consumer.stop()));
    await this.#bus?.close();
    this.#redis?.disconnect();
  }
}
