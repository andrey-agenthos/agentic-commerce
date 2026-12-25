import { and, db, eq, inArray, isNull, schema, sql } from '@commerce/db';
import type { ReferenceLookup, ReferenceSource } from '../attributes/reference-targets.js';
import { slugBase } from '../attributes/rules.js';

// Products and variants as targets of reference attributes (F06 §5.13.11).

const { product, productVariant } = schema;

const visibleProducts = (channelId: string) => sql`exists (select 1 from product_channel_listing c
  where c.product_id = ${product.id} and c.channel_id = ${channelId} and c.is_visible_cached
    and (c.unpublish_at is null or c.unpublish_at > now()))`;

function productWhere(by: ReferenceLookup) {
  if ('slug' in by) return eq(product.slug, by.slug);
  if ('externalReference' in by) return eq(product.external_reference, by.externalReference);
  return inArray(product.id, [...by.ids]);
}

export const productReferences: ReferenceSource = {
  async find(by) {
    const rows = await db
      .select()
      .from(product)
      .where(and(productWhere(by), isNull(product.deleted_at)));
    return rows.map((row) => ({
      id: row.id,
      entityType: 'product' as const,
      slug: row.slug,
      name: row.name,
      typeId: row.product_type_id,
      productId: null,
    }));
  },
  async visibleIn(ids, channelId) {
    const rows = await db
      .select({ id: product.id })
      .from(product)
      .where(
        and(
          inArray(product.id, [...ids]),
          isNull(product.deleted_at),
          eq(product.status, 'active'),
          visibleProducts(channelId),
        ),
      );
    return rows.map((row) => row.id);
  },
};

export const variantReferences: ReferenceSource = {
  async find(by) {
    // A variant has no slug of its own.
    if ('slug' in by) return [];
    const rows = await db
      .select({ variant: productVariant, product })
      .from(productVariant)
      .innerJoin(product, eq(product.id, productVariant.product_id))
      .where(
        and(
          'externalReference' in by
            ? eq(productVariant.external_reference, by.externalReference)
            : inArray(productVariant.id, [...by.ids]),
          isNull(productVariant.deleted_at),
          isNull(product.deleted_at),
        ),
      );
    return rows.map(({ variant, product: parent }) => ({
      id: variant.id,
      entityType: 'product_variant' as const,
      slug: variant.sku === null ? parent.slug : `${parent.slug}-${slugBase(variant.sku, '')}`,
      name: variant.name ? `${parent.name} – ${variant.name}` : parent.name,
      typeId: parent.product_type_id,
      productId: parent.id,
    }));
  },
  async visibleIn(ids, channelId) {
    const rows = await db
      .select({ id: productVariant.id })
      .from(productVariant)
      .innerJoin(product, eq(product.id, productVariant.product_id))
      .where(
        and(
          inArray(productVariant.id, [...ids]),
          isNull(productVariant.deleted_at),
          isNull(product.deleted_at),
          eq(product.status, 'active'),
          visibleProducts(channelId),
        ),
      );
    return rows.map((row) => row.id);
  },
};
