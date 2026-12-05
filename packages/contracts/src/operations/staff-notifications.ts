// F05 §5.14, §9.5 (slice F05.13): staff alert types and each person's preferences. Handlers:
// apps/api/src/staff-notifications. Routing is the pure resolver in ../staff-alerts.ts.
import { z } from 'zod';
import { ALERT_GROUPS } from '../staff-alerts.js';
import { registry } from './registry.js';

const AlertKey = z.string().min(1).max(64);
const Delivery = z.enum(['immediate', 'hourly_digest', 'daily_digest']);
const SlackTarget = z
  .object({
    connection_id: z.string().min(1).max(64),
    channel: z.string().min(1).max(200).optional(),
    user: z.string().min(1).max(64).optional(),
  })
  .refine((value) => (value.channel === undefined) !== (value.user === undefined), {
    message: 'Give either a channel or a user.',
  });

export const StaffAlertTypeSchema = z.object({
  key: z.string(),
  group: z.enum(ALERT_GROUPS),
  required_permission: z.string().nullable(),
  owner_only: z.boolean(),
  defaults: z.object({ in_app: z.boolean(), email: z.boolean() }),
  config: z.record(z.string(), z.enum(['money', 'int', 'bool', 'uuid_list'])),
  severity: z.enum(['info', 'warning', 'critical']),
  /** Whether the caller holds the permission, so the screen can hide what they cannot receive. */
  user_has_permission: z.boolean(),
});
export type StaffAlertTypeView = z.infer<typeof StaffAlertTypeSchema>;

export const StaffNotificationPreferenceSchema = z.object({
  alert_type: z.string(),
  in_app: z.boolean(),
  email: z.boolean(),
  slack: z.boolean(),
  slack_target: SlackTarget.nullable(),
  delivery: Delivery,
  channel_ids: z.array(z.string()).nullable(),
  config: z.record(z.string(), z.unknown()),
  muted_until: z.iso.datetime().nullable(),
  /** No row yet: these are the catalog defaults. */
  is_default: z.boolean(),
  updated_at: z.iso.datetime().nullable(),
});
export type StaffNotificationPreference = z.infer<typeof StaffNotificationPreferenceSchema>;
const Preferences = z.object({
  user_id: z.string(),
  items: z.array(StaffNotificationPreferenceSchema),
});

export const staffAlertTypeList = registry.define({
  name: 'staff_alert_type.list',
  surface: 'admin',
  kind: 'get',
  title: 'List the staff alert types',
  summary:
    'The catalog of alerts staff can receive, with the permission each needs, its defaults and the thresholds it accepts.',
  input: z.object({}),
  output: z.object({ items: z.array(StaffAlertTypeSchema) }),
  permissions: ['dashboard:read'],
  http: { method: 'GET', path: '/staff-alert-type' },
});

export const staffNotificationPreferenceList = registry.define({
  name: 'staff_notification_preference.list',
  surface: 'admin',
  kind: 'get',
  title: 'List notification preferences',
  summary:
    'The effective preference of a person for every alert type: the stored row, or the catalog defaults flagged `is_default`. Other people need `settings:write`.',
  input: z.object({ user_id: z.string().optional() }),
  output: Preferences,
  permissions: ['dashboard:read'],
  http: { method: 'GET', path: '/staff-notification-preference' },
});

export const staffNotificationPreferenceUpdate = registry.define({
  name: 'staff_notification_preference.update',
  surface: 'admin',
  kind: 'update',
  title: 'Change my notification preferences',
  summary:
    'Changes any subset of fields for several alert types of the caller. Slack needs a target; digests apply to email and Slack.',
  input: z.object({
    items: z
      .array(
        z.object({
          alert_type: AlertKey,
          in_app: z.boolean().optional(),
          email: z.boolean().optional(),
          slack: z.boolean().optional(),
          slack_target: SlackTarget.nullable().optional(),
          delivery: Delivery.optional(),
          channel_ids: z.array(z.string()).max(100).nullable().optional(),
          config: z.record(z.string(), z.unknown()).optional(),
          muted_until: z.iso.datetime().nullable().optional(),
        }),
      )
      .min(1)
      .max(50),
  }),
  output: Preferences,
  permissions: ['dashboard:read'],
  http: { method: 'PATCH', path: '/staff-notification-preference' },
});

export const staffNotificationPreferenceReset = registry.define({
  name: 'staff_notification_preference.reset',
  surface: 'admin',
  kind: 'action',
  title: 'Reset notification preferences',
  summary:
    'Deletes the stored rows so the catalog defaults apply again, for all alert types or the given ones. Other people need `settings:write`.',
  input: z.object({
    user_id: z.string().optional(),
    alert_types: z.array(AlertKey).max(50).optional(),
  }),
  output: Preferences,
  permissions: ['dashboard:read'],
  http: { path: '/staff-notification-preference/reset' },
});

export const staffNotificationPreferenceTest = registry.define({
  name: 'staff_notification_preference.test',
  surface: 'admin',
  kind: 'action',
  title: 'Send a test alert',
  summary: 'Sends a sample alert of the type to the caller through in-app, email or Slack.',
  input: z.object({ alert_type: AlertKey, delivery: z.enum(['in_app', 'email', 'slack']) }),
  output: z.object({ sent: z.boolean() }),
  permissions: ['dashboard:read'],
  http: { path: '/staff-notification-preference/test' },
});
