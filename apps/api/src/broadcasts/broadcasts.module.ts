import {
  broadcastCancel,
  broadcastCreate,
  broadcastDelete,
  broadcastGet,
  broadcastList,
  broadcastPause,
  broadcastPreviewAudience,
  broadcastResume,
  broadcastSchedule,
  broadcastSendNow,
  broadcastStats,
  broadcastUnschedule,
  broadcastUpdate,
  journeyResults,
  journeyResultsList,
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
import { ModuleRef } from '@nestjs/core';
import type { Redis } from 'ioredis';
import type { AutomationDependencies } from '../automations/ports.js';
import { MessageDispatcher } from '../automations/sending.js';
import { AUTOMATION_DEPENDENCIES } from '../automations/tokens.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { ATTRIBUTION_TICK_JOB, attributionTick } from '../results/attribution.js';
import { resultHandlers } from '../results/handlers.js';
import { broadcastHandlers } from './handlers.js';
import {
  BROADCAST_TICK_JOB,
  broadcastSendGuard,
  broadcastTick,
  DEFAULT_BATCH_SIZE,
} from './runtime.js';

export type BroadcastsModuleOptions = {
  /** Recipients queued per step of a large audience. */
  batchSize?: number;
  /** Where the tick jobs are processed. */
  jobsConnection?: Redis;
};

const BROADCAST_OPTIONS = Symbol('BROADCAST_OPTIONS');

/**
 * F19 one-time emails (F19.19 part 1) and the results of one-time emails and automations
 * (F19.20 part 1).
 */
@Module({})
export class BroadcastsModule
  implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
  readonly #log = new Logger('BroadcastsModule');
  readonly #jobs: RunningJobs[] = [];

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(BROADCAST_OPTIONS) private readonly options: BroadcastsModuleOptions,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
  ) {}

  static forRoot(options: BroadcastsModuleOptions = {}): DynamicModule {
    return {
      module: BroadcastsModule,
      providers: [{ provide: BROADCAST_OPTIONS, useValue: options }],
    };
  }

  private get automation(): AutomationDependencies {
    return this.moduleRef.get<AutomationDependencies>(AUTOMATION_DEPENDENCIES, { strict: false });
  }

  private get dispatcher(): MessageDispatcher {
    return this.moduleRef.get(MessageDispatcher, { strict: false });
  }

  /** The tick jobs run these; tests call them instead of waiting for the jobs. */
  advance(): Promise<number> {
    return broadcastTick(this.automation, this.options.batchSize ?? DEFAULT_BATCH_SIZE);
  }

  attribute(): Promise<number> {
    return attributionTick(this.handlers, this.automation);
  }

  onModuleInit(): void {
    const automation = this.automation;
    const dispatcher = this.dispatcher;
    dispatcher.guard(
      'broadcast',
      broadcastSendGuard(() => automation.now()),
    );
    const b = broadcastHandlers(automation, dispatcher);
    this.handlers.implement(broadcastList, b.list);
    this.handlers.implement(broadcastGet, b.get);
    this.handlers.implement(broadcastCreate, b.create);
    this.handlers.implement(broadcastUpdate, b.update);
    this.handlers.implement(broadcastDelete, b.delete);
    this.handlers.implement(broadcastPreviewAudience, b.previewAudience);
    this.handlers.implement(broadcastSchedule, b.schedule);
    this.handlers.implement(broadcastSendNow, b.sendNow);
    this.handlers.implement(broadcastUnschedule, b.unschedule);
    this.handlers.implement(broadcastPause, b.pause);
    this.handlers.implement(broadcastResume, b.resume);
    this.handlers.implement(broadcastCancel, b.cancel);
    this.handlers.implement(broadcastStats, resultHandlers.broadcast);
    this.handlers.implement(journeyResults, resultHandlers.journey);
    this.handlers.implement(journeyResultsList, resultHandlers.journeyList);
  }

  onApplicationBootstrap(): void {
    const connection = this.options.jobsConnection;
    if (!connection) return;
    const onError = (error: unknown) => {
      this.#log.error(error instanceof Error ? error.stack : String(error));
    };
    this.#jobs.push(
      startJobProcessor(BROADCAST_TICK_JOB, () => this.advance(), { connection, onError }),
      startJobProcessor(ATTRIBUTION_TICK_JOB, () => this.attribute(), { connection, onError }),
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.#jobs.map((job) => job.stop()));
  }
}
