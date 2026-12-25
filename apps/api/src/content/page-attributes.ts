import {
  ApiError,
  encodePublicId,
  type AssignedAttribute,
  type Page,
  type PageTranslation,
  type StorefrontPage,
} from '@commerce/contracts';
import { db, eq, inArray, schema, sql, type SQL } from '@commerce/db';
import { holds } from '../attributes/filters.js';
import { refreshReferenceRows } from '../attributes/references.js';
import { invalid } from '../attributes/support.js';
import type { OperationContext } from '../gateway/handlers.js';
import { attributeView } from '../products/storefront-attributes.js';
import type { PageAttributes } from './ports.js';

// F21 §8.2 and BR-F21-08: the attribute values of pages. F06 stores and validates them; this file
// adds what publishing asks for and the reads of the page operations.

type PageRow = schema.PageRow;
type PageFilter = { slug: string; values: readonly string[] };

/** The values of pages as the admin outputs embed them, by raw page id. */
export async function assignedToPages(
  attributes: PageAttributes,
  rows: readonly Pick<PageRow, 'id' | 'page_type_id'>[],
): Promise<Map<string, AssignedAttribute[]>> {
  const out = new Map<string, AssignedAttribute[]>();
  for (const [typeId, ids] of idsByType(rows)) {
    for (const [id, values] of await attributes.assigned('page', typeId, ids)) out.set(id, values);
  }
  return out;
}

/** The storefront pages with the values shoppers see in the channel and the roles of their types. */
export async function withAttributes(
  attributes: PageAttributes,
  rows: readonly PageRow[],
  pages: readonly StorefrontPage[],
  channel: { id: string; locale: string },
): Promise<StorefrontPage[]> {
  if (rows.length === 0) return [];
  const byType = idsByType(rows);
  const shown = new Map<string, StorefrontPage['attributes']>();
  for (const [typeId, ids] of byType) {
    const found = await attributes.storefrontPages(typeId, ids, {
      locale: channel.locale,
      channelId: channel.id,
    });
    for (const [id, values] of found) shown.set(id, values.map(attributeView));
  }
  const roles = await rolesOf([...byType.keys()]);
  return pages.map((page, index) => {
    const row = rows[index] as PageRow;
    return {
      ...page,
      page_type: { ...page.page_type, roles: roles.get(row.page_type_id) ?? {} },
      attributes: shown.get(row.id) ?? [],
    };
  });
}

/** The role map of page types with attribute slugs in place of ids, by raw type id. */
async function rolesOf(typeIds: readonly string[]): Promise<Map<string, Record<string, string>>> {
  const rows = await db
    .select({
      typeId: schema.pageType.id,
      roles: schema.pageType.role_attribute_map,
      attributeId: schema.attribute.id,
      slug: schema.attribute.slug,
    })
    .from(schema.pageType)
    .innerJoin(
      schema.pageTypeAttribute,
      eq(schema.pageTypeAttribute.page_type_id, schema.pageType.id),
    )
    .innerJoin(schema.attribute, eq(schema.attribute.id, schema.pageTypeAttribute.attribute_id))
    .where(inArray(schema.pageType.id, [...typeIds]));
  const out = new Map<string, Record<string, string>>();
  for (const row of rows) {
    const roles = out.get(row.typeId) ?? {};
    for (const [role, id] of Object.entries(row.roles)) {
      if (id === row.attributeId) roles[role] = row.slug;
    }
    out.set(row.typeId, roles);
  }
  return out;
}

function idsByType(rows: readonly Pick<PageRow, 'id' | 'page_type_id'>[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const row of rows) out.set(row.page_type_id, [...(out.get(row.page_type_id) ?? []), row.id]);
  return out;
}

/** The texts the pages hold in attributes, per page and language (F21.12). */
export async function translatedTexts(
  attributes: PageAttributes,
  pageIds: readonly string[],
): Promise<(pageId: string, locale: string) => PageTranslation['attributes']> {
  const found = await attributes.translations('page', [...new Set(pageIds)]);
  return (pageId, locale) =>
    found
      .filter((text) => text.ownerId === pageId && text.locale === locale)
      .map((text) => ({
        attribute_id: encodePublicId('atr', text.attributeId),
        plain_text: text.plain_text,
        rich_text: text.rich_text,
        is_outdated: text.isOutdated,
      }));
}

/**
 * §8.2: a published page needs every required attribute (REQUIRED on `attributes.<slug>`); any
 * other page gets a warning for each one it lacks.
 */
export async function checkRequired(
  attributes: PageAttributes,
  page: Pick<PageRow, 'id' | 'status'>,
): Promise<Page['warnings']> {
  const missing = await attributes.missingRequired([{ kind: 'page', id: page.id }]);
  const items = missing.map((item) => ({
    code: 'REQUIRED' as const,
    field: `attributes.${item.slug}`,
    details: { attribute: item.slug, name: item.name },
  }));
  if (page.status === 'published' && items.length > 0) throw new ApiError(items);
  return items;
}

/** The reference values that point at a renamed page follow its name and slug (F06 §10.3). */
export async function refreshPageReferences(context: OperationContext, page: PageRow) {
  await refreshReferenceRows({ ...context, environmentId: page.environment_id }, 'page', [
    {
      id: page.id,
      entityType: 'page',
      slug: page.slug,
      name: page.title,
      typeId: page.page_type_id,
      productId: null,
    },
  ]);
}

/** Pages `p` that hold one of the values of every attribute named. */
export function heldBy(filters: readonly PageFilter[] | undefined): SQL {
  if (filters === undefined || filters.length === 0) return sql`true`;
  return sql.join(
    filters.map((filter) =>
      holds('page', sql`p.id`, {
        attribute: `slug:${filter.slug}`,
        values: filter.values.map((value) => (value.startsWith('atv_') ? value : `slug:${value}`)),
      }),
    ),
    sql` and `,
  );
}

/** The attributes shoppers can filter pages of a type by (`page_type_attribute.is_filterable`). */
export async function filterableOf(pageTypeId: string) {
  return db
    .select({ attribute: schema.attribute })
    .from(schema.pageTypeAttribute)
    .innerJoin(schema.attribute, eq(schema.attribute.id, schema.pageTypeAttribute.attribute_id))
    .where(
      sql`${schema.pageTypeAttribute.page_type_id} = ${pageTypeId} and ${schema.pageTypeAttribute.is_filterable}
        and ${schema.attribute.visible_in_storefront}`,
    )
    .orderBy(schema.pageTypeAttribute.sort, schema.attribute.slug)
    .then((rows) => rows.map((row) => row.attribute));
}

/** Refuses a storefront filter on an attribute the page type does not offer as a filter. */
export async function checkFilterable(
  pageTypeId: string,
  filters: readonly PageFilter[] | undefined,
): Promise<void> {
  if (filters === undefined) return;
  const allowed = await filterableOf(pageTypeId);
  for (const [index, filter] of filters.entries()) {
    const known = allowed.some(
      (attribute) =>
        attribute.slug === filter.slug || attribute.previous_slugs.includes(filter.slug),
    );
    if (!known) throw invalid(`filter.attributes[${String(index)}].slug`, 'not_filterable');
  }
}

/** BR-F21-02: attributes whose values pages hold are removed only with a confirmation. */
export async function dropValues(
  attributes: PageAttributes,
  pageTypeId: string,
  attributeIds: readonly string[],
  confirmed: boolean,
): Promise<void> {
  if (attributeIds.length === 0) return;
  const pages = await attributes.pagesHolding(pageTypeId, attributeIds);
  if (pages.length === 0) return;
  if (!confirmed) {
    throw new ApiError({
      code: 'CONFIRMATION_REQUIRED',
      field: 'confirm_value_loss',
      details: { affected_pages: pages.length },
    });
  }
  await attributes.deleteHeld('page', pages, attributeIds);
}
