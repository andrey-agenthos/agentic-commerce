import {
  encodePublicId,
  MAX_PATTERN_REDIRECTS,
  urlPatternRule,
  type EventEnvelope,
} from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import { emitRedirect } from './redirects.js';

/**
 * F21 BR-F21-53: `seo_settings.updated` with another product, category, collection or brand URL
 * pattern. One pattern rule moves all URLs when the old URL holds every value of the new one
 * (`/products/:slug` → `/p/:slug`); else each public entity gets an exact 301 from its old URL,
 * in batches. Runs in the worker, so saving the settings does not wait for it.
 */

type Kind = 'product' | 'category' | 'collection' | 'brand';
const PREFIX: Record<Kind, string> = {
  product: 'prd',
  category: 'cat',
  collection: 'col',
  brand: 'brd',
};
const BATCH = 1000;
const SYSTEM = { created_by_type: 'system', updated_by_type: 'system' } as const;

type Entity = { id: string; slug: string; path: string };

/** The public entities of a kind after `cursor`, by id. */
async function batchOf(environmentId: string, kind: Kind, cursor: string | null) {
  const from = {
    product: sql`select id, slug, slug as path from product where deleted_at is null
      and (first_published_at is not null or status = 'active')`,
    category: sql`select id, slug, slug_path as path from category where is_visible`,
    collection: sql`select id, slug, slug as path from collection c where exists (
      select 1 from collection_channel_listing l where l.collection_id = c.id
        and (l.is_published or l.published_at is not null))`,
    brand: sql`select id, slug, slug as path from brand where is_visible`,
  }[kind];
  const found = await db.execute<Entity>(sql`${from} and environment_id = ${environmentId}
    ${cursor === null ? sql`` : sql`and id > ${cursor}`} order by id limit ${BATCH}`);
  return found.rows;
}

/** Same as `renderPattern` of apps/api: URL-safe values, `{path}` keeps its slashes. */
const render = (pattern: string, kind: Kind, entity: Entity) =>
  pattern.replace(/\{(slug|path|id)\}/g, (_, name: string) =>
    name === 'id'
      ? encodePublicId(PREFIX[kind], entity.id)
      : (name === 'path' ? entity.path : entity.slug).split('/').map(encodeURIComponent).join('/'),
  );

async function redirectEach(environmentId: string, kind: Kind, before: string, after: string) {
  let cursor: string | null = null;
  for (let done = 0; done < MAX_PATTERN_REDIRECTS; done += BATCH) {
    const batch: Entity[] = await batchOf(environmentId, kind, cursor);
    const rows = batch
      .map((entity) => ({ entity, source: render(before, kind, entity) }))
      .filter(({ entity, source }) => source !== render(after, kind, entity))
      .map(({ entity, source }) => ({
        environment_id: environmentId,
        match_type: 'exact' as const,
        source_path: source,
        source_path_normalized: source.toLowerCase(),
        target_type: 'entity' as const,
        target_entity_type: kind,
        target_entity_id: entity.id,
        status_code: 301,
        origin: 'auto_path_change' as const,
        origin_entity_type: kind,
        origin_entity_id: entity.id,
        ...SYSTEM,
      }));
    // A rule that is already there (the merchant's own, or a run before a retry) stays.
    if (rows.length > 0) await db.insert(schema.urlRedirect).values(rows).onConflictDoNothing();
    if (batch.length < BATCH) return;
    cursor = batch.at(-1)?.id ?? null;
  }
}

/** The one rule of a change that a rule can express; false when it cannot. */
async function redirectAll(environmentId: string, before: string, after: string) {
  const ofPatterns = and(
    eq(schema.urlRedirect.environment_id, environmentId),
    eq(schema.urlRedirect.is_enabled, true),
    eq(schema.urlRedirect.match_type, 'pattern'),
    eq(schema.urlRedirect.origin, 'auto_path_change'),
  );
  const actor = { updated_by_type: SYSTEM.updated_by_type, updated_by_id: null };
  const version = sql`${schema.urlRedirect.version} + 1`;
  // Back to a pattern used before: its URLs are live again.
  const back = urlPatternRule(after, after)?.source.toLowerCase();
  const changed = [];
  if (back !== undefined) {
    changed.push(
      ...(await db
        .update(schema.urlRedirect)
        .set({ is_enabled: false, disabled_reason: 'reclaimed', version, ...actor })
        .where(and(ofPatterns, eq(schema.urlRedirect.source_path_normalized, back)))
        .returning()),
    );
  }
  const rule = urlPatternRule(before, after);
  if (rule === null) {
    for (const row of changed) await emitRedirect('url_redirect.updated', row);
    return false;
  }
  const source = rule.source.toLowerCase();
  // The rules of earlier changes lead to the new URLs at once (BR-F21-42).
  changed.push(
    ...(await db
      .update(schema.urlRedirect)
      .set({ target_path: rule.target, version, ...actor })
      .where(
        and(
          ofPatterns,
          eq(schema.urlRedirect.target_path, urlPatternRule(before, before)?.target ?? before),
        ),
      )
      .returning()),
  );
  for (const row of changed) await emitRedirect('url_redirect.updated', row);
  const [existing] = await db
    .select({ id: schema.urlRedirect.id })
    .from(schema.urlRedirect)
    .where(and(ofPatterns, eq(schema.urlRedirect.source_path_normalized, source)));
  if (existing) return true;
  const [row] = await db
    .insert(schema.urlRedirect)
    .values({
      environment_id: environmentId,
      match_type: 'pattern',
      source_path: rule.source,
      source_path_normalized: source,
      target_type: 'path',
      target_path: rule.target,
      status_code: 301,
      origin: 'auto_path_change',
      ...SYSTEM,
    })
    .returning();
  if (row) await emitRedirect('url_redirect.created', row);
  return true;
}

export async function redirectChangedPatterns(envelope: EventEnvelope, environmentId: string) {
  const change = (envelope.changes ?? {})['url_patterns'];
  if (!Array.isArray(change) || change.length !== 2) return;
  const [before, after] = change as [Record<string, string>, Record<string, string>];
  const [settings] = await db
    .select({ auto: schema.seoSettings.auto_redirect_on_slug_change })
    .from(schema.seoSettings)
    .where(eq(schema.seoSettings.environment_id, environmentId));
  if (settings && !settings.auto) return;
  for (const kind of Object.keys(PREFIX) as Kind[]) {
    const from = before[kind];
    const to = after[kind];
    if (!from || !to || from === to) continue;
    if (!(await redirectAll(environmentId, from, to))) {
      await redirectEach(environmentId, kind, from, to);
    }
  }
}
