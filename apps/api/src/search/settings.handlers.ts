import { createHash } from 'node:crypto';
import {
  assertExpectedVersion,
  DEFAULT_SEARCH_SETTINGS,
  MAX_FACETS,
  MAX_SEARCHABLE_FIELDS,
  MAX_VARIANT_LEVEL_FACETS,
  SEARCH_SETTINGS_SECTIONS,
  searchError,
  type EffectiveSearchSettings,
  type Facet,
  type SearchableField,
  type SearchSettings,
  type SearchSettingsSection,
  type searchSettingsGet,
  type searchSettingsResetChannelOverride,
  type searchSettingsUpdate,
} from '@commerce/contracts';
import { and, db, eq, isNull, schema, sql } from '@commerce/db';
import { emit, environmentOf, invalid, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import type { SearchDependencies } from './ports.js';
import { actorColumns, channelIds, creatorColumns, iso, publicId, rawId } from './support.js';

// F22 §9.2.1 search settings (slice F22.1): one default row per environment (engine, query log)
// and optional channel rows whose non-null sections override it (§5.1.0). A settings change that
// touches index-affecting sections sets `reindex_required` (BR-F22-006); the blue/green build it
// asks for comes with F22.3.

type SettingsRow = schema.SearchSettingsRow;
type Sections = Partial<Record<SearchSettingsSection, unknown>>;

/** BR-F22-008: attribute input types a searchable field may use. */
const SEARCHABLE_INPUT_TYPES = new Set([
  'dropdown',
  'multiselect',
  'swatch',
  'plain_text',
  'rich_text',
  'numeric',
  'boolean',
  'reference',
]);

export const sectionsOf = (row: SettingsRow | undefined): Sections => {
  const out: Sections = {};
  for (const section of SEARCH_SETTINGS_SECTIONS) {
    const value = row?.[section];
    if (value !== null && value !== undefined) out[section] = value;
  }
  return out;
};

/** Built-in default ← environment row ← channel row, section by section. */
export function mergeSettings(...layers: Sections[]): EffectiveSearchSettings {
  const merged: Record<string, unknown> = { ...DEFAULT_SEARCH_SETTINGS };
  for (const layer of layers) Object.assign(merged, layer);
  return merged as EffectiveSearchSettings;
}

/** sha256 of the index-affecting parts: analyzers, the searchable field set, facet sources. */
export function settingsHash(settings: EffectiveSearchSettings): string {
  const fields = settings.searchable_fields
    .map((field) => `${field.field}:${field.attribute_id ?? ''}:${field.mode}`)
    .sort();
  const facets = settings.facets
    .map(
      (facet) =>
        `${facet.source}:${facet.attribute_id ?? ''}:${String(facet.variant_level ?? false)}`,
    )
    .sort();
  const analyzers = Object.entries(settings.analyzer_overrides).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return createHash('sha256').update(JSON.stringify({ fields, facets, analyzers })).digest('hex');
}

const isSet = (value: unknown) => value !== null && value !== undefined;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const LOCALE_KEY = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

export function settingsHandlers(deps: SearchDependencies) {
  async function selectRow(
    environmentId: string,
    channelId: string | null,
    lock = false,
  ): Promise<SettingsRow | undefined> {
    const query = db
      .select()
      .from(schema.searchSettings)
      .where(
        and(
          eq(schema.searchSettings.environment_id, environmentId),
          channelId === null
            ? isNull(schema.searchSettings.channel_id)
            : eq(schema.searchSettings.channel_id, channelId),
        ),
      )
      .limit(1);
    const rows = await (lock ? query.for('update') : query);
    return rows[0];
  }

  async function resolveChannel(environmentId: string, ref: string | undefined) {
    if (ref === undefined) return null;
    const [id] = await channelIds(deps, environmentId, [ref], 'channel');
    return id ?? null;
  }

  async function present(
    environmentId: string,
    channelId: string | null,
    row?: SettingsRow,
  ): Promise<SearchSettings> {
    const base = await selectRow(environmentId, null);
    const own = channelId === null ? base : row;
    const settings =
      channelId === null
        ? mergeSettings(sectionsOf(base))
        : mergeSettings(sectionsOf(base), sectionsOf(own));
    const overrides = Object.fromEntries(
      SEARCH_SETTINGS_SECTIONS.map((section) => [section, isSet(own?.[section])]),
    ) as Record<SearchSettingsSection, boolean>;
    return {
      channel_id: channelId === null ? null : publicId('chn', channelId),
      engine: base?.engine ?? 'built_in',
      integration_connection_id:
        base?.integration_connection_id === undefined || base.integration_connection_id === null
          ? null
          : publicId('con', base.integration_connection_id),
      settings,
      overrides,
      settings_hash: own?.settings_hash ?? settingsHash(settings),
      reindex_required: own?.reindex_required ?? false,
      version: own?.version ?? 0,
      updated_at: own ? iso(own.updated_at) : null,
    };
  }

  /** Sections given in the request, checked against BR-F22-007/008 and S-1..S-10. */
  async function validate(environmentId: string, input: Sections, isChannel: boolean) {
    if (isChannel && isSet(input.query_log)) throw invalid('query_log', 'default_only');
    const fields = input.searchable_fields as SearchableField[] | null | undefined;
    if (fields) {
      if (fields.length > MAX_SEARCHABLE_FIELDS) {
        throw searchError('SEARCH_SETTINGS_LIMIT', 'searchable_fields', {
          max: MAX_SEARCHABLE_FIELDS,
        });
      }
      const ids = new Map<number, string>();
      const seen = new Set<string>();
      fields.forEach((field, index) => {
        const at = `searchable_fields[${String(index)}]`;
        if ((field.field === 'attribute') !== (field.attribute_id !== undefined)) {
          throw invalid(
            `${at}.attribute_id`,
            field.field === 'attribute' ? 'required' : 'forbidden',
          );
        }
        if (field.attribute_id !== undefined) {
          ids.set(index, rawId('atr', field.attribute_id, `${at}.attribute_id`));
        }
        const key = `${field.field}:${ids.get(index) ?? ''}`;
        if (seen.has(key)) throw invalid(at, 'duplicate');
        seen.add(key);
      });
      const found = await deps.attributes.describe(environmentId, [...ids.values()]);
      for (const [index, id] of ids) {
        const attribute = found.get(id);
        const at = `searchable_fields[${String(index)}].attribute_id`;
        if (!attribute) throw invalid(at, 'not_found');
        if (!SEARCHABLE_INPUT_TYPES.has(attribute.inputType)) throw invalid(at, 'not_searchable');
        fields[index] = { ...fields[index], attribute_id: publicId('atr', id) } as SearchableField;
      }
    }
    const facets = input.facets as Facet[] | null | undefined;
    if (facets) {
      if (facets.length > MAX_FACETS) {
        throw searchError('SEARCH_SETTINGS_LIMIT', 'facets', { max: MAX_FACETS });
      }
      const variantLevel = facets.filter((facet) => facet.variant_level === true).length;
      if (variantLevel > MAX_VARIANT_LEVEL_FACETS) {
        throw searchError('SEARCH_SETTINGS_LIMIT', 'facets', {
          max_variant_level: MAX_VARIANT_LEVEL_FACETS,
        });
      }
      const ids = new Map<number, string>();
      const keys = new Set<string>();
      facets.forEach((facet, index) => {
        const at = `facets[${String(index)}]`;
        if (keys.has(facet.key)) throw invalid(`${at}.key`, 'duplicate');
        keys.add(facet.key);
        if ((facet.source === 'attribute') !== (facet.attribute_id !== undefined)) {
          throw invalid(
            `${at}.attribute_id`,
            facet.source === 'attribute' ? 'required' : 'forbidden',
          );
        }
        if (facet.hierarchical === true && facet.source !== 'category') {
          throw invalid(`${at}.hierarchical`, 'category_only');
        }
        if (facet.attribute_id !== undefined) {
          ids.set(index, rawId('atr', facet.attribute_id, `${at}.attribute_id`));
        }
      });
      const found = await deps.attributes.describe(environmentId, [...ids.values()]);
      for (const [index, id] of ids) {
        const attribute = found.get(id);
        const at = `facets[${String(index)}].attribute_id`;
        if (!attribute) throw invalid(at, 'not_found');
        if (!attribute.filterableInStorefront) throw invalid(at, 'not_filterable');
        facets[index] = { ...facets[index], attribute_id: publicId('atr', id) } as Facet;
      }
    }
    const sort = input.sort_options as EffectiveSearchSettings['sort_options'] | null | undefined;
    if (sort) {
      if (!sort.enabled.includes(sort.search_default)) {
        throw invalid('sort_options.search_default', 'not_enabled');
      }
      if (!sort.enabled.includes(sort.browse_default)) {
        throw invalid('sort_options.browse_default', 'not_enabled');
      }
    }
    const typo = input.typo_tolerance as
      EffectiveSearchSettings['typo_tolerance'] | null | undefined;
    if (typo && typo.min_word_length_two_typos < typo.min_word_length_one_typo) {
      throw invalid('typo_tolerance.min_word_length_two_typos', 'below_one_typo');
    }
    const pagination = input.pagination as EffectiveSearchSettings['pagination'] | null | undefined;
    if (pagination && pagination.default_per_page > pagination.max_per_page) {
      throw invalid('pagination.default_per_page', 'above_max');
    }
    for (const section of ['stop_words', 'analyzer_overrides'] as const) {
      const value = input[section] as Record<string, unknown> | null | undefined;
      for (const key of Object.keys(value ?? {})) {
        if (!LOCALE_KEY.test(key)) throw invalid(`${section}.${key}`, 'locale');
      }
    }
  }

  /** Channel rows inherit the default: refresh their hash after a default change. */
  async function refreshChannelHashes(environmentId: string, base: SettingsRow) {
    const rows = await db
      .select()
      .from(schema.searchSettings)
      .where(
        sql`${schema.searchSettings.environment_id} = ${environmentId}
          and ${schema.searchSettings.channel_id} is not null`,
      );
    for (const row of rows) {
      const hash = settingsHash(mergeSettings(sectionsOf(base), sectionsOf(row)));
      if (hash === row.settings_hash) continue;
      await db
        .update(schema.searchSettings)
        .set({ settings_hash: hash, reindex_required: true })
        .where(eq(schema.searchSettings.id, row.id));
    }
  }

  /** Writes `next` sections of one scope; returns null when nothing changed. */
  async function write(
    context: OperationContext,
    operation: string,
    channelId: string | null,
    next: Sections,
    expectedVersion?: number,
  ) {
    const environment = environmentOf(context);
    const row = await selectRow(environment.id, channelId, true);
    assertExpectedVersion(row?.version ?? 0, expectedVersion);
    const base = channelId === null ? undefined : await selectRow(environment.id, null);
    const before = sectionsOf(row);
    const changes: Record<string, [unknown, unknown]> = {};
    for (const section of SEARCH_SETTINGS_SECTIONS) {
      if (!(section in next)) continue;
      const value = next[section] ?? null;
      if (!same(before[section], value)) changes[section] = [before[section] ?? null, value];
    }
    if (Object.keys(changes).length === 0) return { row, changed: false };
    const after: Sections = Object.fromEntries(
      SEARCH_SETTINGS_SECTIONS.flatMap((section) => {
        const value = section in changes ? next[section] : before[section];
        return isSet(value) ? [[section, value]] : [];
      }),
    );
    const layers = channelId === null ? [after] : [sectionsOf(base), after];
    const hash = settingsHash(mergeSettings(...layers));
    const previousHash =
      row?.settings_hash ??
      settingsHash(mergeSettings(...(channelId === null ? [] : [sectionsOf(base)])));
    const reindex = (row?.reindex_required ?? false) || hash !== previousHash;
    const values = Object.fromEntries(
      SEARCH_SETTINGS_SECTIONS.map((section) => [section, after[section] ?? null]),
    );
    let saved: SettingsRow;
    if (row) {
      [saved] = (await db
        .update(schema.searchSettings)
        .set({
          ...values,
          settings_hash: hash,
          reindex_required: reindex,
          version: sql`${schema.searchSettings.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.searchSettings.id, row.id))
        .returning()) as [SettingsRow];
    } else {
      [saved] = (await db
        .insert(schema.searchSettings)
        .values({
          environment_id: environment.id,
          channel_id: channelId,
          engine: channelId === null ? 'built_in' : null,
          ...values,
          settings_hash: hash,
          reindex_required: reindex,
          ...creatorColumns(context),
        })
        .returning()) as [SettingsRow];
    }
    if (channelId === null) await refreshChannelHashes(environment.id, saved);
    await writeAudit(deps.audit, context, {
      operation,
      action: row ? 'update' : 'create',
      resource: {
        type: 'search_settings',
        id: saved.id,
        display: channelId === null ? 'default' : publicId('chn', channelId),
      },
      before: row ?? null,
      after: saved,
    });
    await emit(
      context,
      'search_settings.updated',
      saved.id,
      {
        channel_id: channelId === null ? null : publicId('chn', channelId),
        changes,
        reindex_required: reindex,
      },
      changes,
    );
    return { row: saved, changed: true };
  }

  return {
    get: (async (input, context) => {
      const environment = environmentOf(context);
      const channelId = await resolveChannel(environment.id, input.channel);
      const row = channelId === null ? undefined : await selectRow(environment.id, channelId);
      return present(environment.id, channelId, row);
    }) satisfies OperationHandler<typeof searchSettingsGet>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const channelId = await resolveChannel(environment.id, input.channel);
      const next: Sections = {};
      for (const section of SEARCH_SETTINGS_SECTIONS) {
        if (input[section] !== undefined) next[section] = input[section];
      }
      await validate(environment.id, next, channelId !== null);
      const { row } = await write(
        context,
        'search_settings.update',
        channelId,
        next,
        input.expected_version,
      );
      // The rebuild that `reindex_required` asks for is scheduled by F22.3 (index builds).
      return { ...(await present(environment.id, channelId, row)), reindex_scheduled_at: null };
    }) satisfies OperationHandler<typeof searchSettingsUpdate>,

    resetChannelOverride: (async (input, context) => {
      const environment = environmentOf(context);
      const channelId = await resolveChannel(environment.id, input.channel);
      const next = Object.fromEntries(input.sections.map((section) => [section, null]));
      const { row } = await write(
        context,
        'search_settings.reset_channel_override',
        channelId,
        next,
      );
      return present(environment.id, channelId, row);
    }) satisfies OperationHandler<typeof searchSettingsResetChannelOverride>,
  };
}
