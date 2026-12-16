import {
  ApiError,
  TRACKING_SETTINGS_FIELDS,
  assertExpectedVersion,
  type automationSettingsGet,
  type automationSettingsUpdate,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import { environmentOf, invalid, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import type { AutomationDependencies } from './ports.js';
import { presentSettings } from './present.js';
import { ensureSettings } from './store.js';

// F19 §9.8 automation settings (slice F19.1). One row per environment, created on first read.

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

type UpdateInput = Parameters<OperationHandler<typeof automationSettingsUpdate>>[0];

function assertTrackingPermission(input: UpdateInput, context: OperationContext): void {
  const touched = TRACKING_SETTINGS_FIELDS.some((field) => input[field] !== undefined);
  if (touched && !context.principal.permissions.has('automations:write')) {
    throw new ApiError({
      code: 'PERMISSION_DENIED',
      details: { required: ['automations:write'] },
    });
  }
}

function validate(input: UpdateInput): void {
  if (
    input.default_timezone_fallback !== undefined &&
    input.default_timezone_fallback !== null &&
    !isTimeZone(input.default_timezone_fallback)
  ) {
    throw invalid('default_timezone_fallback', 'unknown_timezone');
  }
  for (const [channel, window] of Object.entries(input.quiet_hours ?? {})) {
    if (window.enabled && (window.start === undefined || window.end === undefined)) {
      throw invalid(`quiet_hours.${channel}`, 'window_required');
    }
  }
  if (input.preference_center?.mode === 'headless' && !input.preference_center.headless_url) {
    throw invalid('preference_center.headless_url', 'required_for_headless');
  }
  for (const [channel, rule] of Object.entries(input.double_opt_in ?? {})) {
    if (rule.mode === 'countries' && (rule.countries ?? []).length === 0) {
      throw invalid(`double_opt_in.${channel}.countries`, 'required_for_countries');
    }
  }
  if (input.template_variables && Object.keys(input.template_variables).length > 50) {
    throw invalid('template_variables', 'too_many');
  }
}

const WRITABLE = [
  'tracking_consent_mode',
  'event_retention_days',
  'message_body_retention_days',
  'auto_register_events',
  'auto_register_attributes',
  'bot_filtering_enabled',
  'auto_capture',
  'tracking_health_thresholds',
  'attribution_click_window_hours',
  'attribution_open_window_hours',
  'attribution_event',
  'attribution_include_transactional',
  'default_timezone_fallback',
  'quiet_hours',
  'send_time_default_hour',
  'sandbox_allowlist',
  'is_marketing_paused',
  'link_tracking_default',
  'open_tracking_default',
  'utm_defaults',
  'preference_center',
  'one_click_unsubscribe_scope',
  'double_opt_in',
  'sunset_policy',
  'profile_trait_settings',
  'reporting_currency',
  'channel_locale_policy',
  'template_variables',
] as const;

export function settingsHandlers(deps: AutomationDependencies) {
  return {
    get: (async (_input, context) => {
      const environment = environmentOf(context);
      return presentSettings(await ensureSettings(environment.id));
    }) satisfies OperationHandler<typeof automationSettingsGet>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      assertTrackingPermission(input, context);
      validate(input);
      const before = await ensureSettings(environment.id, { lock: true });
      assertExpectedVersion(before.version, input.expected_version);
      const patch: Record<string, unknown> = {};
      for (const field of WRITABLE) {
        if (input[field] !== undefined) patch[field] = input[field];
      }
      if (Object.keys(patch).length === 0) return presentSettings(before);
      const [row] = await db
        .update(schema.automationSettings)
        .set({
          ...patch,
          version: sql`${schema.automationSettings.version} + 1`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.automationSettings.id, before.id))
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await writeAudit(deps.audit, context, {
        operation: 'automation_settings.update',
        action: 'update',
        resource: { type: 'automation_settings', id: row.id },
        before,
        after: row,
      });
      return presentSettings(row);
    }) satisfies OperationHandler<typeof automationSettingsUpdate>,
  };
}
