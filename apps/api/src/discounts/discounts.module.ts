import {
  discountSettingsGet,
  discountSettingsUpdate,
  promotionActivate,
  promotionArchive,
  promotionBulkArchive,
  promotionBulkDelete,
  promotionBulkEnd,
  promotionBulkPause,
  promotionCreate,
  promotionDelete,
  promotionDuplicate,
  promotionEnd,
  promotionGet,
  promotionList,
  promotionPause,
  promotionResume,
  promotionTranslate,
  promotionUnarchive,
  promotionUnschedule,
  promotionUpdate,
  promotionValidatePredicate,
} from '@commerce/contracts';
import { startJobProcessor, type RunningJobs } from '@commerce/events';
import {
  Inject,
  Logger,
  Module,
  type DynamicModule,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import { AUDIT_WRITER } from '../audit/ports.js';
import { OperationHandlers } from '../gateway/handlers.js';
import {
  resolveDiscountDependencies,
  type DiscountDependencies,
  type DiscountsModuleOptions,
} from './ports.js';
import { promotionHandlers } from './promotion.handlers.js';
import { promotionScheduler } from './scheduler.js';
import { settingsHandlers } from './settings.js';

const DISCOUNT_DEPENDENCIES = Symbol('DISCOUNT_DEPENDENCIES');
const DISCOUNT_OPTIONS = Symbol('DISCOUNT_OPTIONS');

/** The worker schedules this job every minute (apps/worker/src/jobs); the API runs it. */
export const DISCOUNTS_TICK_JOB = 'discounts.tick';

export type DiscountsModuleConfig = DiscountsModuleOptions & {
  /** The Redis connection of the scheduled jobs; without it the scheduler does not run. */
  jobsConnection?: Redis;
};

/** Binds the discount operations of F13: settings (F13.1), promotions and predicates (F13.2, F13.3). */
@Module({})
export class DiscountsModule
  implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
  readonly #log = new Logger(DiscountsModule.name);
  #running: RunningJobs | undefined;

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(DISCOUNT_DEPENDENCIES) private readonly deps: DiscountDependencies,
    @Inject(DISCOUNT_OPTIONS) private readonly config: DiscountsModuleConfig,
  ) {}

  static forRoot(options: DiscountsModuleConfig = {}): DynamicModule {
    const deps = resolveDiscountDependencies(options);
    return {
      module: DiscountsModule,
      providers: [
        { provide: DISCOUNT_DEPENDENCIES, useValue: deps },
        { provide: DISCOUNT_OPTIONS, useValue: options },
        { provide: AUDIT_WRITER, useValue: deps.audit },
      ],
    };
  }

  onApplicationBootstrap(): void {
    const connection = this.config.jobsConnection;
    if (!connection) return;
    const scheduler = promotionScheduler();
    this.#running = startJobProcessor(
      DISCOUNTS_TICK_JOB,
      async () => {
        await scheduler.tick();
      },
      {
        connection,
        onError: (error) => {
          this.#log.error(error instanceof Error ? error.stack : String(error));
        },
      },
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await this.#running?.stop();
  }

  onModuleInit(): void {
    const s = settingsHandlers(this.deps);
    const p = promotionHandlers(this.deps);
    this.handlers.implement(discountSettingsGet, s.get);
    this.handlers.implement(discountSettingsUpdate, s.update);
    this.handlers.implement(promotionCreate, p.create);
    this.handlers.implement(promotionUpdate, p.update);
    this.handlers.implement(promotionGet, p.get);
    this.handlers.implement(promotionList, p.list);
    this.handlers.implement(promotionDelete, p.delete);
    this.handlers.implement(promotionActivate, p.activate);
    this.handlers.implement(promotionUnschedule, p.unschedule);
    this.handlers.implement(promotionPause, p.pause);
    this.handlers.implement(promotionResume, p.resume);
    this.handlers.implement(promotionEnd, p.end);
    this.handlers.implement(promotionArchive, p.archive);
    this.handlers.implement(promotionUnarchive, p.unarchive);
    this.handlers.implement(promotionDuplicate, p.duplicate);
    this.handlers.implement(promotionBulkPause, p.bulkPause);
    this.handlers.implement(promotionBulkEnd, p.bulkEnd);
    this.handlers.implement(promotionBulkArchive, p.bulkArchive);
    this.handlers.implement(promotionBulkDelete, p.bulkDelete);
    this.handlers.implement(promotionTranslate, p.translate);
    this.handlers.implement(promotionValidatePredicate, p.validatePredicate);
  }
}
