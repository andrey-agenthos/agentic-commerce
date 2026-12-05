import { dashboardContext, dashboardNavigation, dashboardSwitchTargets } from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { OperationHandlers } from '../gateway/handlers.js';
import { dashboardHandlers } from './dashboard.handlers.js';
import { DASHBOARD_DIRECTORY, type DashboardDirectory } from './ports.js';

/** Binds the `dashboard.*` operations (F25.1). */
@Module({})
export class DashboardModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(DASHBOARD_DIRECTORY) private readonly directory: DashboardDirectory,
  ) {}

  static forRoot(directory: DashboardDirectory): DynamicModule {
    return {
      module: DashboardModule,
      providers: [{ provide: DASHBOARD_DIRECTORY, useValue: directory }],
    };
  }

  onModuleInit(): void {
    const handlers = dashboardHandlers(this.directory);
    this.handlers.implement(dashboardContext, handlers.context);
    this.handlers.implement(dashboardSwitchTargets, handlers.switchTargets);
    this.handlers.implement(dashboardNavigation, handlers.navigation);
  }
}
