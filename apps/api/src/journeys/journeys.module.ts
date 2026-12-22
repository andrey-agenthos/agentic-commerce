import {
  enrollmentExit,
  enrollmentGet,
  enrollmentList,
  journeyArchive,
  journeyCreate,
  journeyCreateFromRecipe,
  journeyRecipeSettingsUpdate,
  recipeList,
  journeyDraftGet,
  journeyDraftSave,
  journeyGet,
  journeyList,
  journeyPause,
  journeyPublish,
  journeyResume,
  journeyStats,
  journeyStop,
  journeyUpdate,
  journeyValidate,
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
import { AutomationsModule } from '../automations/automations.module.js';
import type { AutomationDependencies } from '../automations/ports.js';
import { AUTOMATION_DEPENDENCIES } from '../automations/tokens.js';
import { OperationHandlers } from '../gateway/handlers.js';
import type { Redis } from 'ioredis';
import { MessageDispatcher } from '../automations/sending.js';
import { startingAudienceIds } from './audience-usage.js';
import { StoredAudiences } from './audiences.js';
import { enrollmentControl } from './control.js';
import { definitionHandlers } from './definition.handlers.js';
import {
  JOURNEY_TICK_JOB,
  journeyEngine,
  type EngineDependencies,
  type JourneyEngine,
} from './engine.js';
import { enrollmentHandlers } from './enrollment.handlers.js';
import type { AudienceEntrySource, ConditionEvaluator } from './ports.js';
import { recipeHandlers } from './recipes/handlers.js';

export type JourneysModuleOptions = {
  /** Audiences ; default: the stored ones (F19.5). Tests may inject their own. */
  audiences?: AudienceEntrySource;
  /** Customer conditions of entry filters and check steps; default: F19.5. */
  conditions?: ConditionEvaluator;
  /** More engines and which one new enrollments go to (EP-6); default: Postgres only. */
  engines?: EngineDependencies['engines'];
  defaultEngine?: EngineDependencies['defaultEngine'];
  /** Where the engine's tick job is processed. */
  jobsConnection?: Redis;
};

const JOURNEY_OPTIONS = Symbol('JOURNEY_OPTIONS');

/** F19 automations (slices F19.13–F19.15, part 1): definitions, the engine and its steps. */
@Module({})
export class JourneysModule implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown {
  readonly #log = new Logger('JourneysModule');
  readonly #jobs: RunningJobs[] = [];
  #engine: JourneyEngine | undefined;

  /** The tick job runs it; tests call it instead of waiting for the job. */
  get engine(): JourneyEngine {
    if (!this.#engine) throw new Error('The automation engine is not assembled yet.');
    return this.#engine;
  }

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(JOURNEY_OPTIONS) private readonly options: JourneysModuleOptions,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
  ) {}

  static forRoot(options: JourneysModuleOptions = {}): DynamicModule {
    return { module: JourneysModule, providers: [{ provide: JOURNEY_OPTIONS, useValue: options }] };
  }

  onModuleInit(): void {
    const automation = this.moduleRef.get<AutomationDependencies>(AUTOMATION_DEPENDENCIES, {
      strict: false,
    });
    const now = () => automation.now();
    const stored = new StoredAudiences(now);
    const audiences = this.options.audiences ?? stored;
    this.moduleRef
      .get(AutomationsModule, { strict: false })
      .audienceUsage.bind({ startingAudienceIds });
    const engine = journeyEngine({
      handlers: this.handlers,
      automation,
      conditions: this.options.conditions ?? stored,
      engines: this.options.engines,
      defaultEngine: this.options.defaultEngine,
    });
    this.moduleRef.get(MessageDispatcher, { strict: false }).guard('journey', engine.sendGuard);
    this.#engine = engine;
    const recipes: ReturnType<typeof recipeHandlers> = recipeHandlers({
      handlers: this.handlers,
      get journeys() {
        return d;
      },
    });
    const d = definitionHandlers({
      onTurnedOn: (journey, context) => recipes.turnedOn(journey, context),
      handlers: this.handlers,
      audiences,
      audit: automation.audit,
      now,
      control: enrollmentControl({ executor: engine.executor, audiences, now }),
    });
    const e = enrollmentHandlers({ audit: automation.audit, executor: engine.executor });
    this.handlers.implement(enrollmentList, e.list);
    this.handlers.implement(enrollmentGet, e.get);
    this.handlers.implement(enrollmentExit, e.exit);
    this.handlers.implement(journeyStats, e.stats);
    this.handlers.implement(journeyList, d.list);
    this.handlers.implement(journeyGet, d.get);
    this.handlers.implement(journeyCreate, d.create);
    this.handlers.implement(journeyUpdate, d.update);
    this.handlers.implement(journeyDraftGet, d.draftGet);
    this.handlers.implement(journeyDraftSave, async (input, context) => {
      const saved = await d.draftSave(input, context);
      if (input.graph ?? input.trigger_config) await recipes.detach(input.id);
      return saved;
    });
    this.handlers.implement(recipeList, recipes.list);
    this.handlers.implement(journeyCreateFromRecipe, recipes.create);
    this.handlers.implement(journeyRecipeSettingsUpdate, recipes.settingsUpdate);
    this.handlers.implement(journeyValidate, d.validate);
    this.handlers.implement(journeyPublish, d.publish);
    this.handlers.implement(journeyPause, d.pause);
    this.handlers.implement(journeyResume, d.resume);
    this.handlers.implement(journeyStop, d.stop);
    this.handlers.implement(journeyArchive, d.archive);
  }

  /** The worker schedules the tick; the steps run here, next to the operations they call. */
  onApplicationBootstrap(): void {
    const connection = this.options.jobsConnection;
    const engine = this.#engine;
    if (!connection || !engine) return;
    this.#jobs.push(
      startJobProcessor(JOURNEY_TICK_JOB, () => engine.tick(), {
        connection,
        onError: (error: unknown) => {
          this.#log.error(error instanceof Error ? error.stack : String(error));
        },
      }),
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.#jobs.map((job) => job.stop()));
  }
}
