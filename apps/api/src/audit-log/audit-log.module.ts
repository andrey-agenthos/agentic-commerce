import {
  auditLogExport,
  auditLogExportGet,
  auditLogGet,
  auditLogList,
  auditLogListForResource,
  auditLogVerifyIntegrity,
} from '@commerce/contracts';
import {
  Inject,
  Module,
  type DynamicModule,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import type { AccessResolver } from '../access/index.js';
import { AUDIT_WRITER, type AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { AllowAllEntitlements, type Entitlements } from '../entitlements/ports.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { auditLogHandlers } from './audit-log.handlers.js';
import { AuditExportRunner } from './export-runner.js';
import {
  AUDIT_LOG_OPTIONS,
  FixedRetention,
  InMemoryExportStorage,
  type AuditExportStorage,
  type AuditRetention,
  type ExportMailer,
} from './ports.js';

export type AuditLogModuleOptions = {
  retention?: AuditRetention;
  entitlements?: Entitlements;
  storage?: AuditExportStorage;
  /** The platform mailer (`auth.mailer`); without one exports finish but nobody is emailed. */
  mailer?: ExportMailer;
  audit?: AuditWriter;
  now?: () => Date;
  /** How often the API process looks for queued exports (default 5 s); 0 turns the timer off (tests call the runner). */
  exportPollMs?: number;
  maxExportRows?: number;
};

type Resolved = Required<Omit<AuditLogModuleOptions, 'mailer' | 'maxExportRows'>> & {
  mailer: ExportMailer;
  maxExportRows?: number;
};

export const AUDIT_LOG_ACCESS = Symbol('AUDIT_LOG_ACCESS');
export const AUDIT_EXPORT_RUNNER = Symbol('AUDIT_EXPORT_RUNNER');

/** Binds the `audit_log.*` operations (F02.11) and runs the export worker. */
@Module({})
export class AuditLogModule implements OnModuleInit, OnApplicationShutdown {
  #timer: NodeJS.Timeout | undefined;
  #busy = false;

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(AUDIT_LOG_OPTIONS) private readonly options: Resolved,
    @Inject(AUDIT_LOG_ACCESS) private readonly access: AccessResolver,
    @Inject(AUDIT_EXPORT_RUNNER) private readonly runner: AuditExportRunner,
  ) {}

  static forRoot(access: AccessResolver, options: AuditLogModuleOptions = {}): DynamicModule {
    const storage = options.storage ?? new InMemoryExportStorage();
    const retention = options.retention ?? new FixedRetention();
    const now = options.now ?? (() => new Date());
    const mailer: ExportMailer = options.mailer ?? { send: () => Promise.resolve() };
    const resolved: Resolved = {
      retention,
      entitlements: options.entitlements ?? new AllowAllEntitlements(),
      storage,
      mailer,
      audit: options.audit ?? new DatabaseAuditWriter(),
      now,
      exportPollMs: options.exportPollMs ?? 5000,
      ...(options.maxExportRows === undefined ? {} : { maxExportRows: options.maxExportRows }),
    };
    return {
      module: AuditLogModule,
      providers: [
        { provide: AUDIT_LOG_OPTIONS, useValue: resolved },
        { provide: AUDIT_LOG_ACCESS, useValue: access },
        { provide: AUDIT_WRITER, useValue: resolved.audit },
        {
          provide: AUDIT_EXPORT_RUNNER,
          useValue: new AuditExportRunner({ storage, mailer, retention, now }),
        },
      ],
      exports: [AUDIT_EXPORT_RUNNER],
    };
  }

  onModuleInit(): void {
    const h = auditLogHandlers({ ...this.options, access: this.access });
    this.handlers.implement(auditLogList, h.list);
    this.handlers.implement(auditLogGet, h.get);
    this.handlers.implement(auditLogListForResource, h.listForResource);
    this.handlers.implement(auditLogExport, h.export);
    this.handlers.implement(auditLogExportGet, h.exportGet);
    this.handlers.implement(auditLogVerifyIntegrity, h.verifyIntegrity);
    if (this.options.exportPollMs > 0) {
      this.#timer = setInterval(() => {
        if (this.#busy) return;
        this.#busy = true;
        void this.runner
          .drain()
          .then(() => this.runner.deleteExpired())
          .catch((error: unknown) => {
            console.error('audit export worker failed', error);
          })
          .finally(() => {
            this.#busy = false;
          });
      }, this.options.exportPollMs);
      this.#timer.unref();
    }
  }

  onApplicationShutdown(): void {
    if (this.#timer) clearInterval(this.#timer);
  }
}
