import {
  ApiError,
  assertExpectedVersion,
  encodePublicId,
  type DeveloperSettings,
  type developerSettingsGet,
  type developerSettingsUpdate,
  type storefrontCachePurge,
} from '@commerce/contracts';
import { afterCommit, db, schema, sql } from '@commerce/db';
import { emitEvent, type CachePurger } from '@commerce/events';
import { writeAudit } from '../attributes/support.js';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import {
  loadDeveloperSettingsRow,
  presentDeveloperSettings,
  type DeveloperSettingsReader,
  type DeveloperSettingsRow,
} from './settings.js';

export type DeveloperSettingsDependencies = {
  reader: DeveloperSettingsReader;
  purger: CachePurger;
  audit: AuditWriter;
  now: () => Date;
};

/** The longest debug window of request logging (§5.17). */
const MAX_DEBUG_WINDOW_MS = 24 * 60 * 60 * 1000;

function invalid(field: string, reason: string): ApiError {
  return new ApiError({ code: 'INVALID', field, details: { reason } });
}

function environmentOf(context: OperationContext) {
  if (!context.environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
  return context.environment;
}

const FIELDS = [
  'default_api_version',
  'storefront_traffic_enabled',
  'admin_allowed_origins',
  'api_ip_allowlist',
  'request_log_sample_rate',
  'request_log_debug_until',
  'mcp_enabled',
  'mcp_default_toolsets',
  'mcp_confirmation_policy',
  'mcp_allow_key_auth',
  'mcp_calls_per_minute',
  'app_install_allowed_domains',
  'webhook_allow_http',
  'storefront_cache_enabled',
  'storefront_cache_ttl_seconds',
  'storefront_cache_swr_seconds',
  'developer_contact_emails',
] as const satisfies readonly (keyof DeveloperSettings)[];

/** Column value of a field as the view shows it. */
function columnValue(field: (typeof FIELDS)[number], value: unknown): unknown {
  if (field === 'request_log_sample_rate') return (value as number).toFixed(4);
  if (field === 'request_log_debug_until') return value === null ? null : new Date(value as string);
  return value;
}

export function developerSettingsHandlers(deps: DeveloperSettingsDependencies) {
  return {
    get: (async (_input, context) => {
      const environment = environmentOf(context);
      return presentDeveloperSettings(await loadDeveloperSettingsRow(environment.id));
    }) satisfies OperationHandler<typeof developerSettingsGet>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const { expected_version: expectedVersion, ...patch } = input;
      const row = await loadDeveloperSettingsRow(environment.id, true);
      const current = presentDeveloperSettings(row);
      assertExpectedVersion(current.version, expectedVersion);

      if (patch.request_log_debug_until) {
        const until = new Date(patch.request_log_debug_until).getTime();
        if (until - deps.now().getTime() > MAX_DEBUG_WINDOW_MS) {
          throw invalid('request_log_debug_until', 'above_maximum');
        }
      }
      // §5.17: plain-HTTP webhook URLs are for development and staging only.
      if (patch.webhook_allow_http === true && environment.kind === 'production') {
        throw invalid('webhook_allow_http', 'not_allowed_in_production');
      }

      const changes: Record<string, [unknown, unknown]> = {};
      const values: Partial<DeveloperSettingsRow> = {};
      for (const field of FIELDS) {
        const next = patch[field];
        if (next === undefined) continue;
        if (JSON.stringify(next) === JSON.stringify(current[field])) continue;
        changes[field] = [current[field], next];
        (values as Record<string, unknown>)[field] = columnValue(field, next);
      }
      if (Object.keys(changes).length === 0) return current;

      const actor = context.principal.actor;
      const [updated] = row
        ? await db
            .update(schema.developerSettings)
            .set({
              ...values,
              version: sql`${schema.developerSettings.version} + 1`,
              updated_by_type: actor.type,
              updated_by_id: actor.id,
            })
            .where(sql`${schema.developerSettings.id} = ${row.id}`)
            .returning()
        : await db
            .insert(schema.developerSettings)
            .values({
              ...values,
              environment_id: environment.id,
              created_by_type: actor.type,
              created_by_id: actor.id,
              updated_by_type: actor.type,
              updated_by_id: actor.id,
            })
            .returning();
      if (!updated) throw new ApiError({ code: 'NOT_FOUND' });
      const view = presentDeveloperSettings(updated);

      await writeAudit(deps.audit, context, {
        operation: 'developer_settings.update',
        action: 'update',
        resource: { type: 'developer_settings', id: updated.id },
        before: row,
        after: updated,
      });
      await emitEvent({
        type: 'developer_settings.updated',
        subject: { id: environment.id },
        data: view,
        changes,
        actor: { type: actor.type as 'user', id: actor.id },
        ...(context.via ? { actorVia: context.via } : {}),
        correlationId: context.requestId,
      });
      afterCommit(() => {
        deps.reader.invalidate(environment.id);
      });
      return view;
    }) satisfies OperationHandler<typeof developerSettingsUpdate>,

    purge: (async (input, context) => {
      const environment = environmentOf(context);
      const tags =
        input.all === true
          ? [`env:${encodePublicId('env', environment.id)}`]
          : [...new Set(input.tags ?? [])];
      await writeAudit(deps.audit, context, {
        operation: 'storefront_cache.purge',
        action: 'execute',
        resource: { type: 'environment', id: environment.id },
        context: { tags },
      });
      // The purge reaches the CDN only once the audit entry is committed.
      afterCommit(() => {
        void deps.purger.purge(environment.id, tags).catch((error: unknown) => {
          console.error('storefront cache purge failed', error);
        });
      });
      return { purge_id: context.requestId, tags_count: tags.length };
    }) satisfies OperationHandler<typeof storefrontCachePurge>,
  };
}
