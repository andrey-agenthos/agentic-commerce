import {
  dashboardLayoutDeleteShared,
  dashboardLayoutGet,
  dashboardLayoutListShared,
  dashboardLayoutResetMine,
  dashboardLayoutSaveMine,
  dashboardLayoutSaveShared,
} from '@commerce/contracts';
import { Inject, Module, type OnModuleInit } from '@nestjs/common';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { dashboardLayoutsHandlers } from './dashboard-layouts.handlers.js';

/** Binds the `dashboard_layout.*` operations (F25.10). */
@Module({})
export class DashboardLayoutsModule implements OnModuleInit {
  constructor(@Inject(OperationHandlers) private readonly handlers: OperationHandlers) {}

  onModuleInit(): void {
    const h = dashboardLayoutsHandlers({ audit: new DatabaseAuditWriter() });
    this.handlers.implement(dashboardLayoutGet, h.get);
    this.handlers.implement(dashboardLayoutSaveMine, h.saveMine);
    this.handlers.implement(dashboardLayoutResetMine, h.resetMine);
    this.handlers.implement(dashboardLayoutListShared, h.listShared);
    this.handlers.implement(dashboardLayoutSaveShared, h.saveShared);
    this.handlers.implement(dashboardLayoutDeleteShared, h.deleteShared);
  }
}
