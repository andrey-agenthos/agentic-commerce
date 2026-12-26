import {
  ApiError,
  encodePublicId,
  type StandardErrorItem,
  type LayoutTranslation,
  type storefrontLayoutTranslate,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import {
  sourceHash,
  translatableEntries,
  type Definitions,
  type LayoutDocument,
  type TranslatableEntry,
} from '@commerce/layouts';
import type { OperationHandler } from '../gateway/handlers.js';
import { activeDefinitions, layoutFacts, loadClientRow, loadLayout } from './layout-store.js';
import type { LayoutsDependencies } from './ports.js';
import type { LayoutCore } from './storefront-layouts.handlers.js';

// F27 §5.5 (slice F27.5): translations of a layout's translatable values, per locale, keyed by
// node id and field path. Each value keeps the hash of the default-locale value it translated, so
// a later default-locale edit marks exactly that value outdated (BR-F27-17); outdated values keep
// being served. Published translations are snapshotted into each revision at publish.

type TranslationRow = typeof schema.storefrontLayoutTranslation.$inferSelect;
export type StoredValue = {
  value: unknown;
  source_hash: string;
  translated_by: 'human' | 'machine';
};
export type StoredValues = Record<string, Record<string, StoredValue>>;
/** A revision's snapshot: `{locale: {node_id: {path: value}}}`. */
export type TranslationSnapshot = Record<string, Record<string, Record<string, unknown>>>;

const iso = (value: Date | string) => new Date(value).toISOString();
const keyOf = (nodeId: string, path: string) => `${nodeId}\u0000${path}`;

function entryMap(doc: LayoutDocument, defs: Definitions): Map<string, TranslatableEntry> {
  return new Map(
    translatableEntries(doc, defs).map((entry) => [keyOf(entry.node_id, entry.path), entry]),
  );
}

async function translationRows(layoutId: string, locale?: string): Promise<TranslationRow[]> {
  return db
    .select()
    .from(schema.storefrontLayoutTranslation)
    .where(
      locale === undefined
        ? sql`${schema.storefrontLayoutTranslation.storefront_layout_id} = ${layoutId}`
        : sql`${schema.storefrontLayoutTranslation.storefront_layout_id} = ${layoutId} and ${schema.storefrontLayoutTranslation.locale} = ${locale}`,
    );
}

/** The response form of a translation: values of nodes still in the draft, with outdated flags. */
export function presentTranslation(
  layoutId: string,
  row: TranslationRow,
  entries: Map<string, TranslatableEntry>,
): LayoutTranslation {
  const values: LayoutTranslation['values'] = {};
  const outdated: LayoutTranslation['outdated'] = [];
  for (const [nodeId, paths] of Object.entries(row.values as StoredValues)) {
    for (const [path, stored] of Object.entries(paths)) {
      const entry = entries.get(keyOf(nodeId, path));
      if (!entry) continue;
      const isOutdated = stored.source_hash !== sourceHash(entry.value);
      (values[nodeId] ??= {})[path] = {
        value: stored.value,
        translated_by: stored.translated_by,
        outdated: isOutdated,
      };
      if (isOutdated) outdated.push({ node_id: nodeId, path });
    }
  }
  return {
    layout_id: encodePublicId('lay', layoutId),
    locale: row.locale,
    status: row.status,
    values,
    outdated,
    updated_at: iso(row.updated_at),
  };
}

/** One locale's translation of a layout, or null (`storefront_layout.get` with `locale`). */
export async function translationOf(
  layoutId: string,
  locale: string,
  doc: LayoutDocument,
  defs: Definitions,
): Promise<LayoutTranslation | null> {
  const [row] = await translationRows(layoutId, locale);
  return row ? presentTranslation(layoutId, row, entryMap(doc, defs)) : null;
}

/** Outdated translated values of every locale (`allowed_actions.outdated_translations`). */
export async function outdatedTranslations(
  layoutId: string,
  doc: LayoutDocument,
  defs: Definitions,
): Promise<{ locale: string; node_id: string; path: string }[]> {
  const entries = entryMap(doc, defs);
  const out: { locale: string; node_id: string; path: string }[] = [];
  for (const row of await translationRows(layoutId)) {
    for (const item of presentTranslation(layoutId, row, entries).outdated) {
      out.push({ locale: row.locale, ...item });
    }
  }
  return out;
}

/** The published translations of the values a revision document has (§5.4 `translations`). */
export async function publishedTranslations(
  layoutId: string,
  doc: LayoutDocument,
  defs: Definitions,
): Promise<TranslationSnapshot> {
  const entries = entryMap(doc, defs);
  const snapshot: TranslationSnapshot = {};
  for (const row of await translationRows(layoutId)) {
    if (row.status !== 'published') continue;
    for (const [nodeId, paths] of Object.entries(row.values as StoredValues)) {
      for (const [path, stored] of Object.entries(paths)) {
        if (!entries.has(keyOf(nodeId, path))) continue;
        ((snapshot[row.locale] ??= {})[nodeId] ??= {})[path] = stored.value;
      }
    }
  }
  return snapshot;
}

/**
 * `restore_revision` (BR-F27-22): the revision's translations replace the stored ones of those
 * locales, hashed against the restored document so they are current.
 */
export async function restoreTranslations(
  layoutId: string,
  environmentId: string,
  snapshot: TranslationSnapshot,
  doc: LayoutDocument,
  defs: Definitions,
  actor: { type: string; id: string | null },
): Promise<void> {
  const entries = entryMap(doc, defs);
  for (const [locale, nodes] of Object.entries(snapshot)) {
    const values: StoredValues = {};
    for (const [nodeId, paths] of Object.entries(nodes)) {
      for (const [path, value] of Object.entries(paths)) {
        const entry = entries.get(keyOf(nodeId, path));
        if (!entry) continue;
        (values[nodeId] ??= {})[path] = {
          value,
          source_hash: sourceHash(entry.value),
          translated_by: 'human',
        };
      }
    }
    await db
      .insert(schema.storefrontLayoutTranslation)
      .values({
        environment_id: environmentId,
        storefront_layout_id: layoutId,
        locale,
        values,
        status: 'published',
        updated_by_type: actor.type as never,
        updated_by_id: actor.id,
      })
      .onConflictDoUpdate({
        target: [
          schema.storefrontLayoutTranslation.environment_id,
          schema.storefrontLayoutTranslation.storefront_layout_id,
          schema.storefrontLayoutTranslation.locale,
        ],
        set: {
          values,
          status: 'published',
          updated_at: sql`now()`,
          updated_by_type: actor.type as never,
          updated_by_id: actor.id,
        },
      });
  }
}

/** A value a field can hold in another locale: the default value's shape, within its limits. */
function valueIssue(entry: TranslatableEntry, value: unknown): string | null {
  if (entry.spec.type === 'text') {
    if (typeof value !== 'string') return 'type';
    const max = typeof entry.spec['max'] === 'number' ? entry.spec['max'] : undefined;
    if (max !== undefined && Array.from(value).length > max) return 'max_length';
    return null;
  }
  // rich_text and other translatable values: the same JSON shape as the default value.
  const shape = (v: unknown) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);
  return shape(value) === shape(entry.value) || entry.value === undefined ? null : 'type';
}

export function layoutTranslationHandlers(deps: LayoutsDependencies, core: LayoutCore) {
  const translate: OperationHandler<typeof storefrontLayoutTranslate> = async (input, context) => {
    const environment = core.environmentOf(context);
    const row = await loadLayout(input.id, { lock: true });
    await core.assertChannelWrite(context, row.channel_id);
    const locales = await deps.locales.enabled();
    if (!locales.active.has(input.locale) || locales.default === input.locale) {
      throw new ApiError({
        code: 'INVALID',
        field: 'locale',
        details: {
          reason: locales.default === input.locale ? 'default_locale' : 'not_enabled',
        },
      });
    }
    const { definitions } = await activeDefinitions(await loadClientRow(row.storefront_client_id));
    const doc = row.draft_document as unknown as LayoutDocument;
    const entries = entryMap(doc, definitions);

    const [existing] = await db
      .select()
      .from(schema.storefrontLayoutTranslation)
      .where(
        sql`${schema.storefrontLayoutTranslation.storefront_layout_id} = ${row.id} and ${schema.storefrontLayoutTranslation.locale} = ${input.locale}`,
      )
      .for('update');
    // Values of nodes no longer in the draft are dropped (BR-F27-13).
    const values: StoredValues = {};
    for (const [nodeId, paths] of Object.entries((existing?.values ?? {}) as StoredValues)) {
      for (const [path, stored] of Object.entries(paths)) {
        if (entries.has(keyOf(nodeId, path))) (values[nodeId] ??= {})[path] = stored;
      }
    }
    const issues: StandardErrorItem[] = [];
    const changed: { node_id: string; path: string }[] = [];
    for (const [nodeId, paths] of Object.entries(input.values)) {
      for (const [path, value] of Object.entries(paths)) {
        const field = `values.${nodeId}.${path}`;
        const entry = entries.get(keyOf(nodeId, path));
        if (!entry) {
          issues.push({ code: 'INVALID', field, details: { reason: 'not_translatable' } });
          continue;
        }
        if (value === null) {
          if (values[nodeId]) Reflect.deleteProperty(values[nodeId], path);
          changed.push({ node_id: nodeId, path });
          continue;
        }
        const problem = valueIssue(entry, value);
        if (problem !== null) {
          issues.push({
            code: 'INVALID',
            field,
            details: {
              reason: problem,
              ...(problem === 'max_length' ? { max: entry.spec['max'] } : {}),
            },
          });
          continue;
        }
        (values[nodeId] ??= {})[path] = {
          value,
          source_hash: sourceHash(entry.value),
          translated_by: input.translated_by ?? 'human',
        };
        changed.push({ node_id: nodeId, path });
      }
    }
    if (issues.length > 0) throw new ApiError(issues);
    for (const nodeId of Object.keys(values)) {
      if (Object.keys(values[nodeId] ?? {}).length === 0) Reflect.deleteProperty(values, nodeId);
    }

    const status = input.status ?? existing?.status ?? 'draft';
    const actor = context.principal.actor;
    const [saved] = await db
      .insert(schema.storefrontLayoutTranslation)
      .values({
        environment_id: environment.id,
        storefront_layout_id: row.id,
        locale: input.locale,
        values,
        status,
        updated_by_type: actor.type,
        updated_by_id: actor.id,
      })
      .onConflictDoUpdate({
        target: [
          schema.storefrontLayoutTranslation.environment_id,
          schema.storefrontLayoutTranslation.storefront_layout_id,
          schema.storefrontLayoutTranslation.locale,
        ],
        set: {
          values,
          status,
          updated_at: sql`now()`,
          updated_by_type: actor.type,
          updated_by_id: actor.id,
        },
      })
      .returning();
    if (!saved) throw new ApiError({ code: 'INTERNAL' });
    // A published translation reaches the storefront with the next publish.
    if (status === 'published' && row.published_revision_id !== null) {
      await db
        .update(schema.storefrontLayout)
        .set({ has_unpublished_changes: true })
        .where(sql`${schema.storefrontLayout.id} = ${row.id}`);
    }
    const facts = await layoutFacts(row);
    await emitEvent({
      type: 'storefront_layout.translation.updated',
      subject: { id: row.id },
      data: { layout_id: encodePublicId('lay', row.id), locale: input.locale, paths: changed },
      actor: core.actorOf(context),
      ...core.via(context),
      correlationId: context.requestId,
    });
    await core.audit(context, 'storefront_layout.translate', 'update', row, row, facts.clientKey, {
      locale: input.locale,
      status,
      paths: changed,
    });
    return presentTranslation(row.id, saved, entries);
  };

  return { translate };
}
