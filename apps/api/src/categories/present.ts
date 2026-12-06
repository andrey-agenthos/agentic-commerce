import { encodePublicId, type Category, type CategoryTranslation } from '@commerce/contracts';
import { db, inArray, schema } from '@commerce/db';
import { omit } from '../attributes/support.js';
import { categorySourceHash, idsOfPath, type CategoryRow } from './tree.js';

const iso = (date: Date) => date.toISOString();
const cat = (id: string) => encodePublicId('cat', id);
const ast = (id: string) => encodePublicId('ast', id);

/** The sort of the root fallback (BR-F08-15). */
export const ROOT_DEFAULT_SORT = 'best_selling' as const;

type TranslationRow = schema.CategoryTranslationRow;

export function presentTranslation(row: TranslationRow, current: CategoryRow): CategoryTranslation {
  return {
    locale: row.locale,
    name: row.name,
    slug: row.slug,
    slug_path: row.slug_path,
    description: row.description,
    seo_title: row.seo_title,
    seo_description: row.seo_description,
    background_alt: row.background_alt,
    status: row.status,
    translated_by: row.translated_by,
    is_outdated: row.source_hash !== categorySourceHash(current),
  };
}

type Facts = {
  id: string;
  name: string;
  slug: string;
  is_visible: boolean;
  default_sort: string | null;
};

/** What `present` needs besides the rows: the chain of every row and the translations. */
export async function loadPresentation(rows: readonly CategoryRow[]) {
  const chainIds = new Set<string>();
  for (const row of rows) for (const id of idsOfPath(row.path)) chainIds.add(id);
  const [chainRows, translations, pins] = await Promise.all([
    chainIds.size === 0
      ? []
      : db
          .select({
            id: schema.category.id,
            name: schema.category.name,
            slug: schema.category.slug,
            is_visible: schema.category.is_visible,
            default_sort: schema.category.default_sort,
          })
          .from(schema.category)
          .where(inArray(schema.category.id, [...chainIds])),
    rows.length === 0
      ? []
      : db
          .select()
          .from(schema.categoryTranslation)
          .where(
            inArray(
              schema.categoryTranslation.category_id,
              rows.map((row) => row.id),
            ),
          )
          .orderBy(schema.categoryTranslation.locale),
    pinCounts(rows.map((row) => row.id)),
  ]);
  const chain = new Map<string, Facts>(chainRows.map((row) => [row.id, row]));
  const byCategory = new Map<string, TranslationRow[]>();
  for (const row of translations) {
    const list = byCategory.get(row.category_id) ?? [];
    list.push(row);
    byCategory.set(row.category_id, list);
  }
  return { chain, translations: byCategory, pins };
}

/** Pins per category (F08.4 fills `category_product_pin`; until then none). */
function pinCounts(ids: readonly string[]): Promise<Map<string, number>> {
  return Promise.resolve(new Map<string, number>(ids.map((id) => [id, 0] as const).slice(0, 0)));
}

export type Presentation = Awaited<ReturnType<typeof loadPresentation>>;

export function presentCategory(row: CategoryRow, loaded: Presentation): Category {
  const ids = idsOfPath(row.path);
  const ancestors = ids.slice(0, -1).flatMap((id) => {
    const facts = loaded.chain.get(id);
    return facts ? [{ id: cat(id), name: facts.name, slug: facts.slug }] : [];
  });
  const parentFacts = row.parent_id === null ? undefined : loaded.chain.get(row.parent_id);
  let effectiveSort: string = ROOT_DEFAULT_SORT;
  for (const id of ids.toReversed()) {
    const sort = id === row.id ? row.default_sort : (loaded.chain.get(id)?.default_sort ?? null);
    if (sort !== null) {
      effectiveSort = sort;
      break;
    }
  }
  const effectiveVisible = ids.every((id) =>
    id === row.id ? row.is_visible : (loaded.chain.get(id)?.is_visible ?? true),
  );
  return {
    id: cat(row.id),
    name: row.name,
    slug: row.slug,
    slug_path: row.slug_path,
    parent: parentFacts ? { id: cat(parentFacts.id), name: parentFacts.name } : null,
    depth: row.depth,
    sort_order: row.sort_order,
    ancestors,
    description: row.description,
    background_image:
      row.background_asset_id === null
        ? null
        : { asset_id: ast(row.background_asset_id), alt: row.background_alt },
    icon: row.icon_asset_id === null ? null : { asset_id: ast(row.icon_asset_id) },
    is_visible: row.is_visible,
    effective_visibility: effectiveVisible,
    default_sort: row.default_sort,
    effective_default_sort: effectiveSort as Category['effective_default_sort'],
    facet_config: row.facet_config,
    layout_key: row.layout_key,
    seo: {
      title: row.seo_title,
      description: row.seo_description,
      keywords: row.seo_keywords ?? [],
      og_image_asset_id: row.og_image_asset_id === null ? null : ast(row.og_image_asset_id),
      canonical_url: row.canonical_url,
      noindex: row.noindex,
      structured_data_overrides: row.structured_data_overrides,
    },
    children_count: row.children_count,
    product_count_direct: row.product_count_direct,
    product_count_total: row.product_count_total,
    pins_count: loaded.pins.get(row.id) ?? 0,
    external_reference: row.external_reference,
    translations: (loaded.translations.get(row.id) ?? [])
      .filter(
        (translation) =>
          translation.name !== null || translation.slug !== null || hasContent(translation),
      )
      .map((translation) => presentTranslation(translation, row)),
    metadata: row.metadata,
    private_metadata: row.private_metadata,
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

/** A row that only holds a computed `slug_path` is not a translation the merchant wrote. */
const hasContent = (row: TranslationRow): boolean =>
  row.description !== null ||
  row.seo_title !== null ||
  row.seo_description !== null ||
  row.background_alt !== null;

export async function presentMany(rows: readonly CategoryRow[]): Promise<Category[]> {
  const loaded = await loadPresentation(rows);
  return rows.map((row) => presentCategory(row, loaded));
}

export async function presentOne(row: CategoryRow): Promise<Category> {
  return (await presentMany([row]))[0] as Category;
}

/** The event snapshot (§10.1): the admin shape without private metadata and effective fields. */
export async function snapshotOf(row: CategoryRow) {
  const category = await presentOne(row);
  return omit(category, 'private_metadata', 'effective_visibility', 'effective_default_sort');
}
