import {
  enrollmentExit,
  enrollmentGet,
  enrollmentList,
  journeyArchive,
  journeyCreate,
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
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { AutomationDependencies } from '../automations/ports.js';
import { AUTOMATION_DEPENDENCIES } from '../automations/tokens.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { definitionHandlers, type EnrollmentControl } from './definition.handlers.js';
import { enrollmentHandlers } from './enrollment.handlers.js';
import type { JourneyExecutor } from './executor.js';
import { NoAudiences, type AudienceEntrySource } from './ports.js';

export type JourneysModuleOptions = {
  /** Audiences (F19.5); until bound nobody is in any of them. */
  audiences?: AudienceEntrySource;
};

const JOURNEY_OPTIONS = Symbol('JOURNEY_OPTIONS');

/** F19 automations (slices F19.13–F19.15, part 1): definitions, the engine and its steps. */
@Module({})
export class JourneysModule implements OnModuleInit {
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
    const control: EnrollmentControl = {
      exitAll: () => Promise.resolve(),
      resumeAll: () => Promise.resolve(),
      enterCurrentMembers: () => Promise.resolve(),
    };
    const d = definitionHandlers({
      handlers: this.handlers,
      audiences: this.options.audiences ?? new NoAudiences(),
      audit: automation.audit,
      now: () => automation.now(),
      control,
    });
    const executor: JourneyExecutor = {
      start: () => Promise.resolve(),
      signal: () => Promise.resolve(),
      resume: () => Promise.resolve(),
      exit: () => Promise.resolve(),
    };
    const e = enrollmentHandlers({ audit: automation.audit, executor });
    this.handlers.implement(enrollmentList, e.list);
    this.handlers.implement(enrollmentGet, e.get);
    this.handlers.implement(enrollmentExit, e.exit);
    this.handlers.implement(journeyStats, e.stats);
    this.handlers.implement(journeyList, d.list);
    this.handlers.implement(journeyGet, d.get);
    this.handlers.implement(journeyCreate, d.create);
    this.handlers.implement(journeyUpdate, d.update);
    this.handlers.implement(journeyDraftGet, d.draftGet);
    this.handlers.implement(journeyDraftSave, d.draftSave);
    this.handlers.implement(journeyValidate, d.validate);
    this.handlers.implement(journeyPublish, d.publish);
    this.handlers.implement(journeyPause, d.pause);
    this.handlers.implement(journeyResume, d.resume);
    this.handlers.implement(journeyStop, d.stop);
    this.handlers.implement(journeyArchive, d.archive);
  }
}
