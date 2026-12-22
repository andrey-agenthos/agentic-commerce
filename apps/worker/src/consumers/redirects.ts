import { decodePublicId, encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { and, db, eq, runInScope, schema, sql } from '@commerce/db';
import { emitEvent, type ConsumerDefinition } from '@commerce/events';

/**
 * F21.6 `url_redirect_auto` consumer (§8.4.5, BR-F21-44, BR-F07-20): when a published product,
 * collection or visible brand changes its slug, F21 adds an exact 301 from the old path to the
 * entity itself (origin `auto_slug_change`), so the old URL keeps working whatever the slug
 * becomes next. Redirects are stored against the default URL form (`/products/{slug}`, …), which
 * the Storefront lookup maps from the channel's own templates (entity-urls.ts in apps/api).
 *
 * Also: a redirect whose source is the new path is disabled (`reclaimed`, the live entity wins),
 * and path redirects that pointed at the old path now point at the entity (chain collapse,
 * BR-F21-42). F21 reacts to the owners' events (open question 4 of §17 decided for events): the
 * F07/F08 handlers stay untouched. Localized slugs follow later.
 */

type Kind = 'product' | 'collection' | 'brand';

const KINDS: Record<string, { kind: Kind; prefix: string; path: (slug: string) => string }> = {
  'product.updated': { kind: 'product', prefix: 'prd', path: (slug) => `/products/${slug}` },
  'collection.updated': {
    kind: 'collection',
    prefix: 'col',
    path: (slug) => `/collections/${slug}`,
  },
  'brand.updated': { kind: 'brand', prefix: 'brd', path: (slug) => `/brands/${slug}` },
};

type RedirectRow = typeof schema.urlRedirect.$inferSelect;

/** The old and new slug when the event changed it, else null. */
export function slugChange(envelope: EventEnvelope): [string, string] | null {
  const change = (envelope.changes ?? {})['slug'];
  if (!Array.isArray(change) || change.length !== 2) return null;
  const [before, after] = change as unknown[];
  if (typeof before !== 'string' || typeof after !== 'string' || before === after) return null;
  return [before, after];
}

const isSet = (value: unknown) => value !== null && value !== undefined;

/** BR-F21-44: only an entity that is or was public gets an automatic redirect. */
export function wasPublic(kind: Kind, data: unknown): boolean {
  const snapshot = (data ?? {}) as Record<string, unknown>;
  switch (kind) {
    case 'product':
      return isSet(snapshot['first_published_at']) || snapshot['status'] === 'active';
    case 'collection': {
      const listings = snapshot['channel_listings'];
      return (
        Array.isArray(listings) &&
        listings.some((listing: Record<string, unknown>) => {
          return listing['is_published'] === true || isSet(listing['published_at']);
        })
      );
    }
    case 'brand':
      return snapshot['is_visible'] === true;
  }
}

const normalize = (path: string) => path.toLowerCase().replace(/\/+$/, '') || '/';

const iso = (value: Date | string | null) =>
  value === null ? null : new Date(value).toISOString();

const ENTITY_PREFIX: Record<string, string> = {
  product: 'prd',
  category: 'cat',
  collection: 'col',
  brand: 'brd',
  page: 'pag',
};

/** The `UrlRedirectSchema` event data of a row (same as `presentRedirect` in apps/api). */
function present(row: RedirectRow) {
  const entity = (type: string, id: string) => encodePublicId(ENTITY_PREFIX[type] ?? 'ent', id);
  return {
    id: encodePublicId('rdr', row.id),
    match_type: row.match_type,
    source_path: row.source_path,
    source_path_normalized: row.source_path_normalized,
    match_query: row.match_query,
    case_sensitive: row.case_sensitive,
    channel_id: row.channel_id === null ? null : encodePublicId('chn', row.channel_id),
    locale: row.locale,
    apply_to_locale_variants: row.apply_to_locale_variants,
    target_type: row.target_type,
    target_path: row.target_path,
    target_url: row.target_url,
    target_entity:
      row.target_entity_type === null
        ? null
        : {
            type: row.target_entity_type,
            id:
              row.target_entity_id === null
                ? null
                : entity(row.target_entity_type, row.target_entity_id),
          },
    status_code: row.status_code,
    preserve_query: row.preserve_query,
    preserve_suffix: row.preserve_suffix,
    is_forced: row.is_forced,
    is_enabled: row.is_enabled,
    disabled_reason: row.disabled_reason,
    priority: row.priority,
    origin: row.origin,
    origin_entity:
      row.origin_entity_type === null || row.origin_entity_id === null
        ? null
        : {
            type: row.origin_entity_type,
            id: entity(row.origin_entity_type, row.origin_entity_id),
          },
    starts_at: iso(row.starts_at),
    expires_at: iso(row.expires_at),
    note: row.note,
    hit_count: row.hit_count,
    last_hit_at: iso(row.last_hit_at),
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

const SYSTEM = { type: 'system', id: null } as const;

async function emitRedirect(
  type: 'url_redirect.created' | 'url_redirect.updated',
  row: RedirectRow,
) {
  await emitEvent({ type, subject: { id: row.id }, data: present(row), actor: SYSTEM });
}

/** Writes the redirects of one slug change; returns the redirect from the old path. */
export async function redirectSlugChange(
  environmentId: string,
  kind: Kind,
  entityId: string,
  from: string,
  to: string,
): Promise<RedirectRow | null> {
  const [settings] = await db
    .select({ auto: schema.seoSettings.auto_redirect_on_slug_change })
    .from(schema.seoSettings)
    .where(eq(schema.seoSettings.environment_id, environmentId));
  if (settings && !settings.auto) return null;
  const source = normalize(from);
  const live = normalize(to);
  if (source === live) return null;
  const target = {
    target_type: 'entity' as const,
    target_path: null,
    target_url: null,
    target_entity_type: kind,
    target_entity_id: entityId,
  };
  const actor = { updated_by_type: SYSTEM.type, updated_by_id: null };
  const enabledExact = and(
    eq(schema.urlRedirect.environment_id, environmentId),
    eq(schema.urlRedirect.is_enabled, true),
    eq(schema.urlRedirect.match_type, 'exact'),
  );

  // The live entity answers its new path (BR-F21-43).
  const reclaimed = await db
    .update(schema.urlRedirect)
    .set({
      is_enabled: false,
      disabled_reason: 'reclaimed',
      version: sql`${schema.urlRedirect.version} + 1`,
      ...actor,
    })
    .where(
      and(
        enabledExact,
        eq(schema.urlRedirect.is_forced, false),
        eq(schema.urlRedirect.source_path_normalized, live),
      ),
    )
    .returning();
  for (const row of reclaimed) await emitRedirect('url_redirect.updated', row);

  // Chains end at the entity, not at its old path (BR-F21-42).
  const collapsed = await db
    .update(schema.urlRedirect)
    .set({ ...target, version: sql`${schema.urlRedirect.version} + 1`, ...actor })
    .where(
      and(
        eq(schema.urlRedirect.environment_id, environmentId),
        eq(schema.urlRedirect.target_type, 'path'),
        sql`lower(rtrim(${schema.urlRedirect.target_path}, '/')) = ${source}`,
      ),
    )
    .returning();
  for (const row of collapsed) await emitRedirect('url_redirect.updated', row);

  const values = {
    ...target,
    status_code: 301,
    origin: 'auto_slug_change' as const,
    origin_entity_type: kind,
    origin_entity_id: entityId,
  };
  const [existing] = await db
    .select()
    .from(schema.urlRedirect)
    .where(
      and(
        enabledExact,
        eq(schema.urlRedirect.source_path_normalized, source),
        sql`${schema.urlRedirect.channel_id} is null and ${schema.urlRedirect.locale} is null`,
      ),
    )
    .limit(1);
  if (existing) {
    // A manual rule for the old path stays the merchant's choice.
    if (existing.origin === 'manual' || existing.origin === 'import') return existing;
    const [row] = await db
      .update(schema.urlRedirect)
      .set({ ...values, version: sql`${schema.urlRedirect.version} + 1`, ...actor })
      .where(eq(schema.urlRedirect.id, existing.id))
      .returning();
    if (row) await emitRedirect('url_redirect.updated', row);
    return row ?? null;
  }
  const [row] = await db
    .insert(schema.urlRedirect)
    .values({
      ...values,
      environment_id: environmentId,
      match_type: 'exact',
      source_path: from,
      source_path_normalized: source,
      created_by_type: SYSTEM.type,
      ...actor,
    })
    .returning();
  if (row) await emitRedirect('url_redirect.created', row);
  return row ?? null;
}

export const redirectSlugChangeConsumer: ConsumerDefinition = {
  key: 'url_redirect_auto',
  types: Object.keys(KINDS),
  async handle(envelope, { scope }) {
    const entry = KINDS[envelope.type];
    const slugs = slugChange(envelope);
    if (!entry || !slugs || scope.kind !== 'environment') return;
    if (!wasPublic(entry.kind, envelope.data)) return;
    const entityId = decodePublicId(entry.prefix, envelope.subject.id);
    if (!entityId) return;
    await runInScope(scope, () =>
      redirectSlugChange(
        scope.environmentId,
        entry.kind,
        entityId,
        entry.path(slugs[0]),
        entry.path(slugs[1]),
      ),
    );
  },
};
