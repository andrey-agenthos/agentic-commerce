import type { AuditWriter } from '../audit/ports.js';

/** Delivers the sample alert of `staff_notification_preference.test` (the F25 inbox and mailer). */
export interface StaffAlertSender {
  sendSample(options: {
    environmentId: string;
    userId: string;
    alertType: string;
    delivery: 'in_app' | 'email' | 'slack';
  }): Promise<boolean>;
}
/** Until F25 delivers alerts nothing is sent, and the test says so. */
export class NoStaffAlertSender implements StaffAlertSender {
  sendSample(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

export type StaffNotificationsDependencies = { audit: AuditWriter; sender: StaffAlertSender };
