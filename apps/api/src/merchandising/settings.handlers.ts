import {
  assertExpectedVersion,
  DEFAULT_MERCHANDISING_SETTINGS,
  MERCHANDISING_SETTINGS_SECTIONS,
  type EffectiveMerchandisingSettings,
  type MerchandisingSettings,
  type MerchandisingSettingsSection,
  type merchandisingSettingsGet,
  type merchandisingSettingsUpdate,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { emit, environmentOf, invalid, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { withDefaults } from './copurchase.js';
import type { MerchandisingDependencies } from './ports.js';

// F11 §5.14 merchandising settings (slice F11.18, part 1): one row per environment, created on the
// first update; a missing row or a missing key reads as the default. The engine reads the same
// row (recommend.ts, mining.ts), so a change applies to the next request or run.

type Row = schema.MerchandisingSettingsRow;

/** The two §8.7.1 values in use; other stored keys belong to the AI slices. */
export function feedbackOf(stored: Record<string, unknown> | undefined) {
  const { adaptive_thresholds, min_decisions } = withDefaults(
    DEFAULT_MERCHANDISING_SETTINGS.feedback,
    stored,
  );
  return { adaptive_thresholds, min_decisions };
}

/** The stored row with the defaults filled in, section by section and key by key. */
export function effectiveSettings(row: Row | undefined): EffectiveMerchandisingSettings {
  const d = DEFAULT_MERCHANDISING_SETTINGS;
  return {
    reason_labels: row?.reason_labels ?? {},
    origin_weights: withDefaults(d.origin_weights, row?.origin_weights),
    copurchase: withDefaults(d.copurchase, row?.copurchase),
    coview: withDefaults(d.coview, row?.coview),
    feedback: feedbackOf(row?.feedback),
    cart_nudges: withDefaults(d.cart_nudges, row?.cart_nudges),
    default_cache_ttl_seconds: row?.default_cache_ttl_seconds ?? d.default_cache_ttl_seconds,
  };
}

function present(row: Row | undefined): MerchandisingSettings {
  return {
    settings: effectiveSettings(row),
    version: row?.version ?? 0,
    updated_at: row?.updated_at.toISOString() ?? null,
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

async function selectRow(environmentId: string, lock = false): Promise<Row | undefined> {
  const query = db
    .select()
    .from(schema.merchandisingSettings)
    .where(sql`environment_id = ${environmentId}`)
    .limit(1);
  const [row] = lock ? await query.for('update') : await query;
  return row;
}

export function settingsHandlers(deps: MerchandisingDependencies) {
  return {
    get: (async (_input, context) => {
      const environment = environmentOf(context);
      return present(await selectRow(environment.id));
    }) satisfies OperationHandler<typeof merchandisingSettingsGet>,

    update: (async (input, context: OperationContext) => {
      const environment = environmentOf(context);
      if (
        input.copurchase !== undefined &&
        input.copurchase.recent_window_days > input.copurchase.window_days
      ) {
        throw invalid('copurchase.recent_window_days', 'exceeds_window');
      }
      const row = await selectRow(environment.id, true);
      assertExpectedVersion(row?.version ?? 0, input.expected_version);
      const before = effectiveSettings(row);
      const changes: Partial<Record<MerchandisingSettingsSection, [unknown, unknown]>> = {};
      for (const section of MERCHANDISING_SETTINGS_SECTIONS) {
        const next = input[section];
        if (next !== undefined && !same(before[section], next)) {
          changes[section] = [before[section], next];
        }
      }
      const changed = Object.keys(changes) as MerchandisingSettingsSection[];
      if (changed.length === 0) return present(row);
      const values = Object.fromEntries(changed.map((section) => [section, input[section]]));
      const actor = {
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      };
      const [saved] = row
        ? await db
            .update(schema.merchandisingSettings)
            .set({
              ...values,
              ...actor,
              updated_at: sql`now()`,
              version: sql`${schema.merchandisingSettings.version} + 1`,
            })
            .where(sql`environment_id = ${environment.id}`)
            .returning()
        : await db
            .insert(schema.merchandisingSettings)
            .values({ environment_id: environment.id, ...values, ...actor })
            .returning();
      if (!saved) throw new Error('merchandising settings were not saved');
      await writeAudit(deps.audit, context, {
        operation: 'merchandising_settings.update',
        action: row ? 'update' : 'create',
        resource: { type: 'merchandising_settings', id: environment.id, display: 'settings' },
        before: row ?? null,
        after: saved,
      });
      await emit(
        context,
        'merchandising.settings.updated',
        environment.id,
        { changed_sections: changed, version: saved.version },
        changes,
      );
      return present(saved);
    }) satisfies OperationHandler<typeof merchandisingSettingsUpdate>,
  };
}
