import {
  ApiError,
  STAFF_ALERT_CATALOG,
  decodePublicId,
  defaultPreference,
  encodePublicId,
  staffAlertType,
  type StaffAlertType,
  type StaffNotificationPreference,
  type staffAlertTypeList,
  type staffNotificationPreferenceList,
  type staffNotificationPreferenceReset,
  type staffNotificationPreferenceTest,
  type staffNotificationPreferenceUpdate,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import type { StaffNotificationsDependencies } from './ports.js';

type Row = typeof schema.staffNotificationPreference.$inferSelect;

function environmentOf(context: OperationContext) {
  if (!context.environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
  return context.environment;
}

const MONEY = /^\d{1,15}(\.\d{1,4})?$/;

function invalid(field: string, reason: string): ApiError {
  return new ApiError({ code: 'INVALID', field, details: { reason } });
}

/** One config value against the kind the catalog declares for its key. */
function checkConfig(entry: StaffAlertType, config: Record<string, unknown>, field: string) {
  for (const [key, value] of Object.entries(config)) {
    const kind = entry.config[key];
    const at = `${field}.${key}`;
    if (!kind) throw invalid(at, 'unknown_config_key');
    if (kind === 'money' && !(typeof value === 'string' && MONEY.test(value))) {
      throw invalid(at, 'money');
    }
    if (
      kind === 'int' &&
      !(typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100000)
    ) {
      throw invalid(at, 'int');
    }
    if (kind === 'bool' && typeof value !== 'boolean') throw invalid(at, 'bool');
    if (
      kind === 'uuid_list' &&
      !(
        Array.isArray(value) &&
        value.length <= 100 &&
        value.every((item) => typeof item === 'string')
      )
    ) {
      throw invalid(at, 'uuid_list');
    }
  }
}

export function staffNotificationsHandlers(deps: StaffNotificationsDependencies) {
  const selfOf = (context: OperationContext): string => {
    const { type, id } = context.principal.actor;
    if (type !== 'user' || !id) {
      throw new ApiError({ code: 'PERMISSION_DENIED', details: { reason: 'staff_user_required' } });
    }
    return id;
  };

  /** The person the call is about: the caller, or someone else when the caller manages settings. */
  function targetOf(userId: string | undefined, context: OperationContext): string {
    const self = selfOf(context);
    if (userId === undefined) return self;
    const target = decodePublicId('usr', userId);
    if (!target) throw new ApiError({ code: 'NOT_FOUND', field: 'user_id' });
    if (target !== self && !context.principal.permissions.has('settings:write')) {
      throw new ApiError({ code: 'PERMISSION_DENIED', details: { required: ['settings:write'] } });
    }
    return target;
  }

  const view = (entry: StaffAlertType, row: Row | undefined): StaffNotificationPreference => {
    const defaults = defaultPreference(entry);
    if (!row) {
      return {
        alert_type: entry.key,
        in_app: defaults.in_app,
        email: defaults.email,
        slack: false,
        slack_target: null,
        delivery: 'immediate',
        channel_ids: null,
        config: {},
        muted_until: null,
        is_default: true,
        updated_at: null,
      };
    }
    return {
      alert_type: entry.key,
      in_app: row.in_app,
      email: row.email,
      slack: row.slack,
      slack_target: row.slack_target as StaffNotificationPreference['slack_target'],
      delivery: row.delivery,
      channel_ids: row.channel_ids?.map((id) => encodePublicId('chn', id)) ?? null,
      config: row.config,
      muted_until: row.muted_until ? new Date(row.muted_until).toISOString() : null,
      is_default: false,
      updated_at: new Date(row.updated_at).toISOString(),
    };
  };

  async function all(userId: string) {
    const rows = await db
      .select()
      .from(schema.staffNotificationPreference)
      .where(sql`${schema.staffNotificationPreference.user_id} = ${userId}::uuid`);
    const byType = new Map(rows.map((row) => [row.alert_type, row]));
    return {
      user_id: encodePublicId('usr', userId),
      items: STAFF_ALERT_CATALOG.map((entry) => view(entry, byType.get(entry.key))),
    };
  }

  async function record(
    context: OperationContext,
    operation: string,
    userId: string,
    action: 'update' | 'delete',
    before: unknown,
    after: unknown,
  ): Promise<void> {
    const environment = environmentOf(context);
    await deps.audit.write({
      operation,
      action,
      organizationId: environment.organizationId,
      storeId: environment.storeId,
      environmentId: environment.id,
      resource: { type: 'staff_notification_preference', id: userId, display: userId },
      actor: context.principal.actor,
      before: (before ?? null) as Record<string, unknown> | null,
      after: (after ?? null) as Record<string, unknown> | null,
      requestId: context.requestId,
      ip: context.request.ip,
      userAgent: context.request.userAgent,
      ...(context.via ? { via: context.via } : {}),
    });
  }

  const types: OperationHandler<typeof staffAlertTypeList> = (_input, context) =>
    Promise.resolve({
      items: STAFF_ALERT_CATALOG.map((entry) => ({
        key: entry.key,
        group: entry.group,
        required_permission: entry.permission,
        owner_only: entry.ownerOnly,
        defaults: entry.defaults,
        config: entry.config,
        severity: entry.severity,
        user_has_permission:
          entry.permission === null || context.principal.permissions.has(entry.permission),
      })),
    });

  const list: OperationHandler<typeof staffNotificationPreferenceList> = async (input, context) =>
    all(targetOf(input.user_id, context));

  async function channelUuids(ids: readonly string[], field: string): Promise<string[]> {
    const uuids = ids.map((id) => {
      const uuid = decodePublicId('chn', id);
      if (!uuid) throw new ApiError({ code: 'INVALID_REFERENCE', field, details: { id } });
      return uuid;
    });
    if (uuids.length === 0) return [];
    const found = await db.execute<{ id: string }>(
      sql`select id from channel where id = any(${sql.raw(`array[${uuids.map((id) => `'${id}'`).join(',')}]::uuid[]`)})`,
    );
    if (found.rows.length !== new Set(uuids).size) {
      throw new ApiError({ code: 'INVALID_REFERENCE', field });
    }
    return uuids;
  }

  const update: OperationHandler<typeof staffNotificationPreferenceUpdate> = async (
    input,
    context,
  ) => {
    const environment = environmentOf(context);
    const userId = selfOf(context);
    const existing = await db
      .select()
      .from(schema.staffNotificationPreference)
      .where(sql`${schema.staffNotificationPreference.user_id} = ${userId}::uuid`);
    const byType = new Map(existing.map((row) => [row.alert_type, row]));
    const seen = new Set<string>();
    const changed: string[] = [];
    for (const [index, item] of input.items.entries()) {
      const at = `items.${String(index)}`;
      const entry = staffAlertType(item.alert_type);
      if (!entry) throw invalid(`${at}.alert_type`, 'unknown_alert_type');
      if (seen.has(entry.key)) throw invalid(`${at}.alert_type`, 'duplicate');
      seen.add(entry.key);
      const current = view(entry, byType.get(entry.key));
      const slackTarget =
        item.slack_target === undefined ? current.slack_target : item.slack_target;
      const slack = item.slack ?? current.slack;
      if (slack && slackTarget === null) {
        throw new ApiError({ code: 'REQUIRED', field: `${at}.slack_target` });
      }
      const config = item.config ?? current.config;
      if (item.config) checkConfig(entry, config, `${at}.config`);
      const channelIds =
        item.channel_ids === undefined
          ? (byType.get(entry.key)?.channel_ids ?? null)
          : item.channel_ids === null
            ? null
            : await channelUuids(item.channel_ids, `${at}.channel_ids`);
      const values = {
        in_app: item.in_app ?? current.in_app,
        email: item.email ?? current.email,
        slack,
        slack_target: (slack || item.slack_target !== undefined
          ? slackTarget
          : null) as Row['slack_target'],
        delivery: item.delivery ?? current.delivery,
        channel_ids: channelIds,
        config,
        muted_until:
          item.muted_until === undefined
            ? (byType.get(entry.key)?.muted_until ?? null)
            : item.muted_until === null
              ? null
              : new Date(item.muted_until),
        updated_at: new Date(),
      };
      await db
        .insert(schema.staffNotificationPreference)
        .values({
          environment_id: environment.id,
          user_id: userId,
          alert_type: entry.key,
          ...values,
        })
        .onConflictDoUpdate({
          target: [
            schema.staffNotificationPreference.environment_id,
            schema.staffNotificationPreference.user_id,
            schema.staffNotificationPreference.alert_type,
          ],
          set: values,
        });
      changed.push(entry.key);
    }
    await record(context, 'staff_notification_preference.update', userId, 'update', null, {
      alert_types: changed,
    });
    return all(userId);
  };

  const reset: OperationHandler<typeof staffNotificationPreferenceReset> = async (
    input,
    context,
  ) => {
    const userId = targetOf(input.user_id, context);
    for (const [index, key] of (input.alert_types ?? []).entries()) {
      if (!staffAlertType(key)) throw invalid(`alert_types.${String(index)}`, 'unknown_alert_type');
    }
    const only = input.alert_types?.length
      ? sql` and ${schema.staffNotificationPreference.alert_type} in (${sql.join(
          input.alert_types.map((key) => sql`${key}`),
          sql`, `,
        )})`
      : sql``;
    await db
      .delete(schema.staffNotificationPreference)
      .where(sql`${schema.staffNotificationPreference.user_id} = ${userId}::uuid${only}`);
    await record(
      context,
      'staff_notification_preference.reset',
      userId,
      'delete',
      { alert_types: input.alert_types ?? 'all' },
      null,
    );
    return all(userId);
  };

  const test: OperationHandler<typeof staffNotificationPreferenceTest> = async (input, context) => {
    const userId = selfOf(context);
    const entry = staffAlertType(input.alert_type);
    if (!entry) throw invalid('alert_type', 'unknown_alert_type');
    if (input.delivery === 'slack') {
      const row = (
        await db
          .select()
          .from(schema.staffNotificationPreference)
          .where(
            sql`${schema.staffNotificationPreference.user_id} = ${userId}::uuid and ${schema.staffNotificationPreference.alert_type} = ${entry.key}`,
          )
      )[0];
      if (!row?.slack_target) throw new ApiError({ code: 'REQUIRED', field: 'slack_target' });
    }
    const sent = await deps.sender.sendSample({
      environmentId: environmentOf(context).id,
      userId,
      alertType: entry.key,
      delivery: input.delivery,
    });
    return { sent };
  };

  return { types, list, update, reset, test };
}
