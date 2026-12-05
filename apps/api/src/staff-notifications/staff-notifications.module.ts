import {
  staffAlertTypeList,
  staffNotificationPreferenceList,
  staffNotificationPreferenceReset,
  staffNotificationPreferenceTest,
  staffNotificationPreferenceUpdate,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { NoStaffAlertSender, type StaffNotificationsDependencies } from './ports.js';
import { staffNotificationsHandlers } from './staff-notifications.handlers.js';

const STAFF_NOTIFICATIONS_DEPENDENCIES = Symbol('STAFF_NOTIFICATIONS_DEPENDENCIES');

/** Binds the `staff_alert_type.*` and `staff_notification_preference.*` operations (F05.13). */
@Module({})
export class StaffNotificationsModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(STAFF_NOTIFICATIONS_DEPENDENCIES) private readonly deps: StaffNotificationsDependencies,
  ) {}

  static forRoot(deps: Partial<StaffNotificationsDependencies> = {}): DynamicModule {
    const resolved: StaffNotificationsDependencies = {
      audit: deps.audit ?? new DatabaseAuditWriter(),
      sender: deps.sender ?? new NoStaffAlertSender(),
    };
    return {
      module: StaffNotificationsModule,
      providers: [{ provide: STAFF_NOTIFICATIONS_DEPENDENCIES, useValue: resolved }],
    };
  }

  onModuleInit(): void {
    const h = staffNotificationsHandlers(this.deps);
    this.handlers.implement(staffAlertTypeList, h.types);
    this.handlers.implement(staffNotificationPreferenceList, h.list);
    this.handlers.implement(staffNotificationPreferenceUpdate, h.update);
    this.handlers.implement(staffNotificationPreferenceReset, h.reset);
    this.handlers.implement(staffNotificationPreferenceTest, h.test);
  }
}
