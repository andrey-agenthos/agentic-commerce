import { decodePublicId, encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { and, db, eq, runInScope, schema, sql } from '@commerce/db';
import { emitEvent, type ConsumerDefinition } from '@commerce/events';
import { redirectChangedPatterns } from './url-patterns.js';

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
 * F07/F08 handlers stay untouched. Localized slugs follow later. The URL of a deleted entity follows
 * `deleted_entity_behavior` (redirectDeletedEntity below), a changed URL pattern gets its rules in
 * url-patterns.ts. Pages redirect in F21's own handlers (apps/api content/page-redirects.ts).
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

export async function emitRedirect(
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

type DeleteBehavior = 'none' | 'gone' | 'redirect_parent' | 'redirect_home';
type DeletedKind = 'product' | 'category' | 'collection' | 'brand';
type Target = Pick<
  RedirectRow,
  | 'target_type'
  | 'target_path'
  | 'target_url'
  | 'target_entity_type'
  | 'target_entity_id'
  | 'status_code'
>;
/** The entity a deleted one leads to: its parent, or what the merchant chose. */
type Heir = { type: 'category' | 'brand'; id: string };

/** Where a deleted entity's URL goes (BR-F21-45, §8.4.5 table): null for `none`. */
export function deletedTarget(behavior: DeleteBehavior, parent: Heir | null): Target | null {
  const none = { target_path: null, target_url: null };
  switch (behavior) {
    case 'none':
      return null;
    case 'gone':
      return {
        ...none,
        target_type: 'none',
        target_entity_type: null,
        target_entity_id: null,
        status_code: 410,
      };
    case 'redirect_parent':
      if (parent !== null)
        return {
          ...none,
          target_type: 'entity',
          target_entity_type: parent.type,
          target_entity_id: parent.id,
          status_code: 301,
        };
      return deletedTarget('redirect_home', null);
    case 'redirect_home':
      return {
        ...none,
        target_type: 'entity',
        target_entity_type: 'home',
        target_entity_id: null,
        status_code: 301,
      };
  }
}

/**
 * F21 §8.4.5 `*.deleted` (AC-F21-17, BR-F21-45): the old URL of a deleted entity that was public
 * follows `seo_settings.deleted_entity_behavior`; a `chosen` heir (the category its products went
 * to, the brand it was merged into) wins over it. Redirects that pointed at the entity are
 * re-targeted the same way (`none`: disabled with `target_deleted`). A manual or imported rule on
 * the old path stays the merchant's choice. Without a `path` only those rules are re-targeted
 * (F08 writes the redirects of its deleted categories itself, BR-F08-12).
 */
export async function redirectDeletedEntity(
  environmentId: string,
  entity: { kind: DeletedKind; id: string; path: string | null },
  options: { parent: Heir | null; chosen?: Heir | null },
): Promise<RedirectRow | null> {
  const [settings] = await db
    .select({ behavior: schema.seoSettings.deleted_entity_behavior })
    .from(schema.seoSettings)
    .where(eq(schema.seoSettings.environment_id, environmentId));
  const behavior = (settings?.behavior[entity.kind] ??
    schema.DEFAULT_DELETED_ENTITY_BEHAVIOR[entity.kind]) as DeleteBehavior;
  const target = options.chosen
    ? deletedTarget('redirect_parent', options.chosen)
    : deletedTarget(behavior, options.parent);
  const actor = { updated_by_type: SYSTEM.type, updated_by_id: null };

  const pointing = and(
    eq(schema.urlRedirect.environment_id, environmentId),
    eq(schema.urlRedirect.is_enabled, true),
    eq(schema.urlRedirect.target_type, 'entity'),
    eq(schema.urlRedirect.target_entity_type, entity.kind),
    eq(schema.urlRedirect.target_entity_id, entity.id),
  );
  const retargeted = await db
    .update(schema.urlRedirect)
    .set({
      ...(target ?? { is_enabled: false, disabled_reason: 'target_deleted' as const }),
      version: sql`${schema.urlRedirect.version} + 1`,
      ...actor,
    })
    .where(pointing)
    .returning();
  for (const row of retargeted) await emitRedirect('url_redirect.updated', row);
  if (target === null || entity.path === null) return null;

  const source = normalize(entity.path);
  const values = {
    ...target,
    origin: 'auto_delete' as const,
    origin_entity_type: entity.kind,
    origin_entity_id: entity.id,
  };
  const [existing] = await db
    .select()
    .from(schema.urlRedirect)
    .where(
      and(
        eq(schema.urlRedirect.environment_id, environmentId),
        eq(schema.urlRedirect.is_enabled, true),
        eq(schema.urlRedirect.match_type, 'exact'),
        eq(schema.urlRedirect.source_path_normalized, source),
        sql`${schema.urlRedirect.channel_id} is null and ${schema.urlRedirect.locale} is null`,
      ),
    )
    .limit(1);
  if (existing) {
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
      source_path: entity.path,
      source_path_normalized: source,
      created_by_type: SYSTEM.type,
      ...actor,
    })
    .returning();
  if (row) await emitRedirect('url_redirect.created', row);
  return row ?? null;
}

/** A restored product answers its URL again: its `auto_delete` redirects are disabled (reclaimed). */
export async function reclaimRestoredProduct(environmentId: string, productId: string) {
  const rows = await db
    .update(schema.urlRedirect)
    .set({
      is_enabled: false,
      disabled_reason: 'reclaimed',
      version: sql`${schema.urlRedirect.version} + 1`,
      updated_by_type: SYSTEM.type,
      updated_by_id: null,
    })
    .where(
      and(
        eq(schema.urlRedirect.environment_id, environmentId),
        eq(schema.urlRedirect.is_enabled, true),
        eq(schema.urlRedirect.origin, 'auto_delete'),
        eq(schema.urlRedirect.origin_entity_type, 'product'),
        eq(schema.urlRedirect.origin_entity_id, productId),
      ),
    )
    .returning();
  for (const row of rows) await emitRedirect('url_redirect.updated', row);
  return rows.length;
}

/** The closest ancestor of a deleted category that still exists (a subtree goes in one delete). */
async function livingAncestor(environmentId: string, slugPath: string): Promise<Heir | null> {
  const parts = slugPath.split('/').slice(0, -1);
  if (parts.length === 0) return null;
  const paths = parts.map((_, index) => parts.slice(0, index + 1).join('/'));
  const found = await db.execute<{ id: string }>(sql`select id from category
    where environment_id = ${environmentId} and slug_path in (${sql.join(
      paths.map((path) => sql`${path}`),
      sql`, `,
    )}) order by depth desc limit 1`);
  const id = found.rows[0]?.id;
  return id === undefined ? null : { type: 'category', id };
}

const heir = (type: Heir['type'], prefix: string, id: unknown): Heir | null => {
  const raw = typeof id === 'string' ? decodePublicId(prefix, id) : undefined;
  return raw ? { type, id: raw } : null;
};

/** The `*.deleted` events and `product.restored` of the `url_redirect_auto` consumer. */
async function handleLifecycle(envelope: EventEnvelope, environmentId: string) {
  const data = (envelope.data ?? {}) as Record<string, unknown>;
  const slug = data['slug'];
  switch (envelope.type) {
    case 'product.restored': {
      const id = decodePublicId('prd', envelope.subject.id);
      if (id) await reclaimRestoredProduct(environmentId, id);
      return;
    }
    case 'product.deleted': {
      const id = decodePublicId('prd', envelope.subject.id);
      if (!id || typeof slug !== 'string' || !wasPublic('product', data)) return;
      await redirectDeletedEntity(
        environmentId,
        { kind: 'product', id, path: `/products/${slug}` },
        { parent: heir('category', 'cat', data['primary_category']) },
      );
      return;
    }
    case 'category.deleted': {
      const id = decodePublicId('cat', envelope.subject.id);
      const path = data['slug_path'];
      if (!id || typeof path !== 'string') return;
      await redirectDeletedEntity(
        environmentId,
        { kind: 'category', id, path: null },
        {
          parent: await livingAncestor(environmentId, path),
          chosen:
            data['products_strategy'] === 'reassign_to'
              ? heir('category', 'cat', data['target_category_id'])
              : null,
        },
      );
      return;
    }
    case 'collection.deleted': {
      const id = decodePublicId('col', envelope.subject.id);
      if (!id || typeof slug !== 'string' || !wasPublic('collection', data)) return;
      await redirectDeletedEntity(
        environmentId,
        { kind: 'collection', id, path: `/collections/${slug}` },
        { parent: null },
      );
      return;
    }
    case 'brand.deleted': {
      const id = decodePublicId('brd', envelope.subject.id);
      if (!id || typeof slug !== 'string' || !wasPublic('brand', data)) return;
      await redirectDeletedEntity(
        environmentId,
        { kind: 'brand', id, path: `/brands/${slug}` },
        { parent: null, chosen: heir('brand', 'brd', data['merged_into_id']) },
      );
    }
  }
}

const LIFECYCLE = [
  'product.deleted',
  'product.restored',
  'category.deleted',
  'collection.deleted',
  'brand.deleted',
];

export const redirectSlugChangeConsumer: ConsumerDefinition = {
  key: 'url_redirect_auto',
  types: [...Object.keys(KINDS), ...LIFECYCLE, 'seo_settings.updated'],
  async handle(envelope, { scope }) {
    if (scope.kind !== 'environment') return;
    if (LIFECYCLE.includes(envelope.type)) {
      await runInScope(scope, () => handleLifecycle(envelope, scope.environmentId));
      return;
    }
    if (envelope.type === 'seo_settings.updated') {
      await runInScope(scope, () => redirectChangedPatterns(envelope, scope.environmentId));
      return;
    }
    const entry = KINDS[envelope.type];
    const slugs = slugChange(envelope);
    if (!entry || !slugs) return;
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
