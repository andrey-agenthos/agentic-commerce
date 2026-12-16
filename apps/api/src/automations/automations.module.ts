import {
  attributeDefinitionArchive,
  attributeDefinitionCreate,
  attributeDefinitionGet,
  attributeDefinitionList,
  attributeDefinitionUpdate,
  automationSettingsGet,
  automationSettingsUpdate,
  eventDefinitionBlock,
  eventDefinitionCreate,
  eventDefinitionGet,
  eventDefinitionList,
  eventDefinitionUnblock,
  eventDefinitionUpdate,
  eventDefinitionValidate,
  personGet,
  personSetTestProfile,
  personUpdateAttributes,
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
import { OperationHandlers } from '../gateway/handlers.js';
import { attributeHandlers } from './attribute.handlers.js';
import { eventHandlers } from './event.handlers.js';
import { personHandlers } from './person.handlers.js';
import {
  resolveAutomationDependencies,
  type AutomationDependencies,
  type AutomationsModuleOptions,
} from './ports.js';
import { settingsHandlers } from './settings.handlers.js';
import { BACKFILL_JOB, backfillTick } from './store.js';

const AUTOMATION_DEPENDENCIES = Symbol('AUTOMATION_DEPENDENCIES');
const AUTOMATION_OPTIONS = Symbol('AUTOMATION_OPTIONS');

/**
 * F19 campaigns and automation. F19.1: automation settings, profile attribute definitions, the
 * event schema registry, person profiles and their backfill.
 */
@Module({})
export class AutomationsModule
  implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
  readonly #log = new Logger('AutomationsModule');
  #backfill: RunningJobs | undefined;

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(AUTOMATION_DEPENDENCIES) private readonly deps: AutomationDependencies,
    @Inject(AUTOMATION_OPTIONS) private readonly options: AutomationsModuleOptions,
  ) {}

  static forRoot(options: AutomationsModuleOptions = {}): DynamicModule {
    return {
      module: AutomationsModule,
      providers: [
        { provide: AUTOMATION_DEPENDENCIES, useValue: resolveAutomationDependencies(options) },
        { provide: AUTOMATION_OPTIONS, useValue: options },
      ],
    };
  }

  onModuleInit(): void {
    const s = settingsHandlers(this.deps);
    this.handlers.implement(automationSettingsGet, s.get);
    this.handlers.implement(automationSettingsUpdate, s.update);
    const a = attributeHandlers(this.deps);
    this.handlers.implement(attributeDefinitionList, a.list);
    this.handlers.implement(attributeDefinitionGet, a.get);
    this.handlers.implement(attributeDefinitionCreate, a.create);
    this.handlers.implement(attributeDefinitionUpdate, a.update);
    this.handlers.implement(attributeDefinitionArchive, a.archive);
    const e = eventHandlers(this.deps);
    this.handlers.implement(eventDefinitionList, e.list);
    this.handlers.implement(eventDefinitionGet, e.get);
    this.handlers.implement(eventDefinitionCreate, e.create);
    this.handlers.implement(eventDefinitionUpdate, e.update);
    this.handlers.implement(eventDefinitionBlock, e.block);
    this.handlers.implement(eventDefinitionUnblock, e.unblock);
    this.handlers.implement(eventDefinitionValidate, e.validate);
    const p = personHandlers(this.deps);
    this.handlers.implement(personGet, p.get);
    this.handlers.implement(personUpdateAttributes, p.updateAttributes);
    this.handlers.implement(personSetTestProfile, p.setTestProfile);
  }

  onApplicationBootstrap(): void {
    const connection = this.options.jobsConnection;
    if (!connection) return;
    // F19 §5.3: profiles of customers that have none yet.
    this.#backfill = startJobProcessor(BACKFILL_JOB, () => backfillTick(this.deps.customers), {
      connection,
      onError: (error) => {
        this.#log.error(error instanceof Error ? error.stack : String(error));
      },
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.#backfill?.stop();
  }
}
