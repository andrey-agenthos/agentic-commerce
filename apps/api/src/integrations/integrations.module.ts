import {
  integrationConnectionConnectLink,
  integrationConnectionCreate,
  integrationConnectionDelete,
  integrationConnectionDisable,
  integrationConnectionEnable,
  integrationConnectionGet,
  integrationConnectionHealthCheck,
  integrationConnectionList,
  integrationConnectionRestore,
  integrationConnectionRetry,
  integrationConnectionSetCredentials,
  integrationConnectionSetDebugLogging,
  integrationConnectionTest,
  integrationConnectionUpdate,
  integrationDefinitionGet,
  integrationDefinitionList,
  integrationLogGet,
  integrationLogList,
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
import { seedIntegrationDefinitions } from './catalog.js';
import { integrationsHandlers } from './integrations.handlers.js';
import {
  resolveIntegrationsDependencies,
  type IntegrationsDependencies,
  type IntegrationsModuleOptions,
} from './ports.js';
import { healthScanner } from './scan.js';
import { IntegrationService } from './service.js';

const INTEGRATIONS_DEPENDENCIES = Symbol('INTEGRATIONS_DEPENDENCIES');
const INTEGRATIONS_OPTIONS = Symbol('INTEGRATIONS_OPTIONS');
export const INTEGRATION_SERVICE = IntegrationService;

/** The worker schedules this job every minute (apps/worker/src/jobs); the API runs it. */
export const INTEGRATIONS_HEALTH_SCAN_JOB = 'integrations.health_scan';

export type IntegrationsModuleConfig = IntegrationsModuleOptions & {
  /** The Redis connection of the scheduled jobs; without it the health scan does not run. */
  jobsConnection?: Redis;
  /** Load the definitions catalog into the database at boot. Default: when the platform database is configured. */
  seedCatalog?: boolean;
};

/**
 * Binds the integration operations of F24 (slices F24.1, F24.2, F24.4): the definitions catalog,
 * connections and credentials, the adapter runtime (`IntegrationService`) and the health scan.
 */
@Module({})
export class IntegrationsModule
  implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
  readonly #log = new Logger(IntegrationsModule.name);
  #running: RunningJobs | undefined;

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(INTEGRATIONS_DEPENDENCIES) private readonly deps: IntegrationsDependencies,
    @Inject(INTEGRATIONS_OPTIONS) private readonly config: IntegrationsModuleConfig,
    @Inject(IntegrationService) private readonly service: IntegrationService,
  ) {}

  static forRoot(options: IntegrationsModuleConfig = {}): DynamicModule {
    const deps = resolveIntegrationsDependencies(options);
    return {
      module: IntegrationsModule,
      providers: [
        { provide: INTEGRATIONS_DEPENDENCIES, useValue: deps },
        { provide: INTEGRATIONS_OPTIONS, useValue: options },
        { provide: IntegrationService, useValue: new IntegrationService(deps) },
        { provide: AUDIT_WRITER, useValue: deps.audit },
      ],
      exports: [IntegrationService],
    };
  }

  async onApplicationBootstrap(): Promise<void> {
    const seed = this.config.seedCatalog ?? Boolean(process.env['DATABASE_URL_PLATFORM']);
    if (seed) {
      try {
        const count = await seedIntegrationDefinitions();
        this.#log.log(`Integration catalog loaded: ${count} definitions.`);
      } catch (error) {
        this.#log.error(error instanceof Error ? error.stack : String(error));
      }
    }
    const connection = this.config.jobsConnection;
    if (!connection) return;
    const scanner = healthScanner(this.service, this.deps.now);
    this.#running = startJobProcessor(
      INTEGRATIONS_HEALTH_SCAN_JOB,
      async () => {
        await scanner.tick();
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
    const h = integrationsHandlers(this.deps, this.service);
    this.handlers.implement(integrationDefinitionList, h.definitionList);
    this.handlers.implement(integrationDefinitionGet, h.definitionGet);
    this.handlers.implement(integrationConnectionList, h.connectionList);
    this.handlers.implement(integrationConnectionGet, h.connectionGet);
    this.handlers.implement(integrationConnectionCreate, h.connectionCreate);
    this.handlers.implement(integrationConnectionUpdate, h.connectionUpdate);
    this.handlers.implement(integrationConnectionSetCredentials, h.connectionSetCredentials);
    this.handlers.implement(integrationConnectionTest, h.connectionTest);
    this.handlers.implement(integrationConnectionEnable, h.connectionEnable);
    this.handlers.implement(integrationConnectionDisable, h.connectionDisable);
    this.handlers.implement(integrationConnectionRetry, h.connectionRetry);
    this.handlers.implement(integrationConnectionDelete, h.connectionDelete);
    this.handlers.implement(integrationConnectionRestore, h.connectionRestore);
    this.handlers.implement(integrationConnectionConnectLink, h.connectionConnectLink);
    this.handlers.implement(integrationConnectionHealthCheck, h.connectionHealthCheck);
    this.handlers.implement(integrationConnectionSetDebugLogging, h.connectionSetDebugLogging);
    this.handlers.implement(integrationLogList, h.logList);
    this.handlers.implement(integrationLogGet, h.logGet);
  }
}
