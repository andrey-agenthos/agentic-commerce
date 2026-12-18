import { createHash } from 'node:crypto';
import {
  ApiError,
  contentError,
  decodePublicId,
  encodePublicId,
  MAX_MENU_ITEMS,
  type Menu,
  type MenuItem,
  type MenuItemInput,
  type MenuLinkType,
  type MenuSummary,
} from '@commerce/contracts';
import { and, asc, db, eq, inArray, schema } from '@commerce/db';
import { invalid, notFound } from '../attributes/support.js';

// F21 menus (slice F21.7, MVP part): lookups, tree validation and the admin shape.

type MenuRow = schema.MenuRow;
type MenuItemRow = schema.MenuItemRow;
type ItemInsert = typeof schema.menuItem.$inferInsert;

export const mnu = (id: string) => encodePublicId('mnu', id);
export const mni = (id: string) => encodePublicId('mni', id);

/** The id prefix and column of each linked target type. */
export const TARGETS = {
  category: { prefix: 'cat', column: 'category_id' },
  collection: { prefix: 'col', column: 'collection_id' },
  page: { prefix: 'pag', column: 'page_id' },
  product: { prefix: 'prd', column: 'product_id' },
  brand: { prefix: 'brd', column: 'brand_id' },
} as const;
export type TargetType = keyof typeof TARGETS;
const isTarget = (type: MenuLinkType): type is TargetType => type in TARGETS;

/** `mnu_…` or `slug:<slug>` → the row. */
export async function findMenu(
  environmentId: string,
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<MenuRow> {
  let where;
  if (ref.startsWith('slug:')) where = eq(schema.menu.slug, ref.slice(5));
  else {
    const id = decodePublicId('mnu', ref);
    if (id === undefined) throw notFound(options.field);
    where = eq(schema.menu.id, id);
  }
  const query = db
    .select()
    .from(schema.menu)
    .where(and(eq(schema.menu.environment_id, environmentId), where))
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field);
  return row;
}

export async function itemsOf(menuId: string): Promise<MenuItemRow[]> {
  return db
    .select()
    .from(schema.menuItem)
    .where(eq(schema.menuItem.menu_id, menuId))
    .orderBy(asc(schema.menuItem.depth), asc(schema.menuItem.sort));
}

/** BR-F21-31: `url` items take http(s), mailto:, tel: or a path; script schemes are refused. */
export function checkMenuUrl(url: string, field: string): void {
  const value = url.trim();
  if (/^(javascript|data|vbscript):/i.test(value))
    throw contentError('URL_SCHEME_FORBIDDEN', field);
  if (/^https?:\/\/[^\s/]+/i.test(value) || /^(mailto|tel):\S+$/i.test(value)) return;
  if (value.startsWith('/') && !value.startsWith('//') && !/\s/.test(value)) return;
  throw new ApiError({ code: 'INVALID_FORMAT', field });
}

export type FlatItem = {
  field: string;
  id: string | undefined;
  parentIndex: number | undefined;
  depth: number;
  sort: number;
  values: Omit<ItemInsert, 'id' | 'environment_id' | 'menu_id' | 'parent_id' | 'depth' | 'sort'>;
};

/** The tree in pre-order (parents first), validated against BR-F21-30/31 and the menu's ids. */
export function flattenTree(
  items: readonly MenuItemInput[],
  maxDepth: number,
  existing: ReadonlySet<string>,
): FlatItem[] {
  const out: FlatItem[] = [];
  const seen = new Set<string>();
  const walk = (
    nodes: readonly MenuItemInput[],
    depth: number,
    parentIndex: number | undefined,
    path: string,
  ) => {
    nodes.forEach((node, sort) => {
      const field = `${path}[${String(sort)}]`;
      if (depth >= maxDepth) {
        throw contentError('MENU_DEPTH_EXCEEDED', field, { max_depth: maxDepth });
      }
      if (out.length >= MAX_MENU_ITEMS) {
        throw new ApiError({
          code: 'TOO_MANY_ITEMS',
          field: 'items',
          details: { max: MAX_MENU_ITEMS },
        });
      }
      let id: string | undefined;
      if (node.id !== undefined) {
        id = decodePublicId('mni', node.id);
        if (id === undefined || !existing.has(id)) throw notFound(`${field}.id`);
        if (seen.has(id)) throw invalid(`${field}.id`, 'duplicate');
        seen.add(id);
      }
      out.push({ field, id, parentIndex, depth, sort, values: itemValues(node, field) });
      walk(node.children ?? [], depth + 1, out.length - 1, `${field}.children`);
    });
  };
  walk(items, 0, undefined, 'items');
  return out;
}

function itemValues(node: MenuItemInput, field: string): FlatItem['values'] {
  const targets: Partial<Record<(typeof TARGETS)[TargetType]['column'], string>> = {};
  let url: string | null = null;
  if (isTarget(node.link_type)) {
    const spec = TARGETS[node.link_type];
    if (node.target_id === undefined || node.target_id === null) {
      throw new ApiError({ code: 'REQUIRED', field: `${field}.target_id` });
    }
    const id = decodePublicId(spec.prefix, node.target_id);
    if (id === undefined) throw notFound(`${field}.target_id`);
    targets[spec.column] = id;
    if (node.url !== undefined && node.url !== null)
      throw invalid(`${field}.url`, 'not_a_url_item');
  } else {
    if (node.target_id !== undefined && node.target_id !== null) {
      throw invalid(`${field}.target_id`, 'no_target_for_link_type');
    }
    if (node.link_type === 'url') {
      if (node.url === undefined || node.url === null) {
        throw new ApiError({ code: 'REQUIRED', field: `${field}.url` });
      }
      checkMenuUrl(node.url, `${field}.url`);
      url = node.url.trim();
    } else if (node.url !== undefined && node.url !== null) {
      throw invalid(`${field}.url`, 'not_a_url_item');
    }
  }
  if (node.use_target_name === true && !isTarget(node.link_type)) {
    throw invalid(`${field}.use_target_name`, 'no_target');
  }
  const channelIds = (node.channel_ids ?? []).map((id, index) => {
    const raw = decodePublicId('chn', id);
    if (raw === undefined) throw notFound(`${field}.channel_ids[${String(index)}]`);
    return raw;
  });
  if (node.channel_visibility === 'selected' && channelIds.length === 0) {
    throw new ApiError({ code: 'REQUIRED', field: `${field}.channel_ids` });
  }
  if (
    node.visible_from &&
    node.visible_until &&
    new Date(node.visible_until) <= new Date(node.visible_from)
  ) {
    throw new ApiError({ code: 'OUT_OF_RANGE', field: `${field}.visible_until` });
  }
  let imageId: string | null = null;
  if (node.image_asset_id !== undefined && node.image_asset_id !== null) {
    const raw = decodePublicId('ast', node.image_asset_id);
    if (raw === undefined) throw notFound(`${field}.image_asset_id`);
    imageId = raw;
  }
  return {
    name: node.name.trim(),
    link_type: node.link_type,
    category_id: targets.category_id ?? null,
    collection_id: targets.collection_id ?? null,
    page_id: targets.page_id ?? null,
    product_id: targets.product_id ?? null,
    brand_id: targets.brand_id ?? null,
    url,
    use_target_name: node.use_target_name ?? false,
    open_in_new_tab: node.open_in_new_tab ?? false,
    rel: [...new Set(node.rel ?? [])],
    badge: node.badge ?? null,
    badge_style: node.badge_style ?? null,
    image_asset_id: imageId,
    description: node.description ?? null,
    style_hint: node.style_hint ?? null,
    is_visible: node.is_visible ?? true,
    channel_visibility: node.channel_visibility ?? 'all',
    channel_ids: channelIds,
    visible_from: node.visible_from ? new Date(node.visible_from) : null,
    visible_until: node.visible_until ? new Date(node.visible_until) : null,
  };
}

/** A foreign-key violation of a target column (the target does not exist) as NOT_FOUND. */
export function missingTarget(error: unknown): unknown {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== null && typeof current === 'object'; depth += 1) {
    const pg = current as { code?: unknown; constraint?: unknown };
    if (pg.code === '23503') {
      const constraint = typeof pg.constraint === 'string' ? pg.constraint : '';
      const column = Object.values(TARGETS).find((spec) => constraint.includes(spec.column));
      return new ApiError({
        code: 'NOT_FOUND',
        field: 'items',
        details: { target: column?.column ?? constraint },
      });
    }
    current = (current as { cause?: unknown }).cause;
  }
  return error;
}

/** The target of an item as `{type, id}` with its public id. */
export function targetOf(row: MenuItemRow): { type: TargetType; id: string } | null {
  for (const [type, spec] of Object.entries(TARGETS) as [
    TargetType,
    (typeof TARGETS)[TargetType],
  ][]) {
    const raw = row[spec.column];
    if (raw !== null) return { type, id: encodePublicId(spec.prefix, raw) };
  }
  return null;
}

export function itemSourceHash(row: Pick<MenuItemRow, 'name' | 'badge' | 'description' | 'url'>) {
  return createHash('sha256')
    .update(JSON.stringify([row.name, row.badge, row.description, row.url]))
    .digest('hex');
}

const iso = (value: Date | string | null) =>
  value === null ? null : new Date(value).toISOString();

export function presentMenuSummary(row: MenuRow): MenuSummary {
  return {
    id: mnu(row.id),
    name: row.name,
    slug: row.slug,
    placement: row.placement,
    description: row.description,
    max_depth: row.max_depth,
    channel_visibility: row.channel_visibility,
    channel_ids: row.channel_ids.map((id) => encodePublicId('chn', id)),
    hide_unavailable_targets: row.hide_unavailable_targets,
    item_count: row.item_count,
    metadata: row.metadata,
    version: row.version,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

/** The menu with its tree (hidden items included) and each item's translations. */
export async function presentMenu(row: MenuRow): Promise<Menu> {
  const items = await itemsOf(row.id);
  const translations =
    items.length === 0
      ? []
      : await db
          .select()
          .from(schema.menuItemTranslation)
          .where(
            inArray(
              schema.menuItemTranslation.menu_item_id,
              items.map((item) => item.id),
            ),
          );
  const byItem = new Map<string, MenuItem['translations']>();
  for (const t of translations.sort((a, b) => a.locale.localeCompare(b.locale))) {
    byItem.set(t.menu_item_id, [
      ...(byItem.get(t.menu_item_id) ?? []),
      { locale: t.locale, name: t.name, badge: t.badge, description: t.description, url: t.url },
    ]);
  }
  const nodes = new Map<string, MenuItem>();
  const roots: MenuItem[] = [];
  for (const item of items) {
    const node: MenuItem = {
      id: mni(item.id),
      parent_id: item.parent_id === null ? null : mni(item.parent_id),
      depth: item.depth,
      sort: item.sort,
      name: item.name,
      link_type: item.link_type,
      target: targetOf(item),
      url: item.url,
      use_target_name: item.use_target_name,
      open_in_new_tab: item.open_in_new_tab,
      rel: item.rel,
      badge: item.badge,
      badge_style: item.badge_style,
      image_asset_id:
        item.image_asset_id === null ? null : encodePublicId('ast', item.image_asset_id),
      description: item.description,
      style_hint: item.style_hint,
      is_visible: item.is_visible,
      channel_visibility: item.channel_visibility,
      channel_ids: item.channel_ids.map((id) => encodePublicId('chn', id)),
      visible_from: iso(item.visible_from),
      visible_until: iso(item.visible_until),
      translations: byItem.get(item.id) ?? [],
      children: [],
    };
    nodes.set(item.id, node);
    const parent = item.parent_id === null ? undefined : nodes.get(item.parent_id);
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return { ...presentMenuSummary(row), items: roots };
}
