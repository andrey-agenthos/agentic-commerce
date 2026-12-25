import { and, db, eq, inArray, schema } from '@commerce/db';
import type { ReferenceSource } from '../attributes/reference-targets.js';

// Brands as targets of reference attributes (F06 §5.13.11).

const { brand } = schema;

export const brandReferences: ReferenceSource = {
  async find(by) {
    const rows = await db
      .select()
      .from(brand)
      .where(
        'slug' in by
          ? eq(brand.slug, by.slug)
          : 'externalReference' in by
            ? eq(brand.external_reference, by.externalReference)
            : inArray(brand.id, [...by.ids]),
      );
    return rows.map((row) => ({
      id: row.id,
      entityType: 'brand' as const,
      slug: row.slug,
      name: row.name,
      typeId: null,
      productId: null,
    }));
  },
  async visibleIn(ids) {
    const rows = await db
      .select({ id: brand.id })
      .from(brand)
      .where(and(inArray(brand.id, [...ids]), eq(brand.is_visible, true)));
    return rows.map((row) => row.id);
  },
};
