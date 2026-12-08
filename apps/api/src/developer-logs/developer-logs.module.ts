import {
  apiRequestLogGet,
  apiRequestLogList,
  domainEventGet,
  domainEventList,
  eventConsumerList,
  eventConsumerReplay,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { developerLogsHandlers } from './developer-logs.handlers.js';

const DEVELOPER_LOGS_OPTIONS = Symbol('DEVELOPER_LOGS_OPTIONS');

export type DeveloperLogsModuleOptions = { audit?: AuditWriter };

/** Request logs, the event explorer and consumer status/replay (F04.23). The gateway writes the logs. */
@Module({})
export class DeveloperLogsModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(DEVELOPER_LOGS_OPTIONS) private readonly options: DeveloperLogsModuleOptions,
  ) {}

  static forRoot(options: DeveloperLogsModuleOptions = {}): DynamicModule {
    return {
      module: DeveloperLogsModule,
      providers: [{ provide: DEVELOPER_LOGS_OPTIONS, useValue: options }],
    };
  }

  onModuleInit(): void {
    const h = developerLogsHandlers({ audit: this.options.audit ?? new DatabaseAuditWriter() });
    this.handlers.implement(apiRequestLogList, h.logList);
    this.handlers.implement(apiRequestLogGet, h.logGet);
    this.handlers.implement(domainEventList, h.eventList);
    this.handlers.implement(domainEventGet, h.eventGet);
    this.handlers.implement(eventConsumerList, h.consumerList);
    this.handlers.implement(eventConsumerReplay, h.consumerReplay);
  }
}
