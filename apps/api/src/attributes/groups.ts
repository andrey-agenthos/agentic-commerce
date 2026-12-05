import { db, inArray, schema } from '@commerce/db';
import type { AttributeGroups, GroupInfo } from './ports.js';

/** The groups of the current environment (`attribute_group`, F06.4), read inside the request's scope. */
export class DatabaseAttributeGroups implements AttributeGroups {
  async lookup(ids: readonly string[]): Promise<Map<string, GroupInfo>> {
    const found = new Map<string, GroupInfo>();
    if (ids.length === 0) return found;
    const rows = await db
      .select({
        id: schema.attributeGroup.id,
        slug: schema.attributeGroup.slug,
        name: schema.attributeGroup.name,
        appliesTo: schema.attributeGroup.applies_to,
      })
      .from(schema.attributeGroup)
      .where(inArray(schema.attributeGroup.id, [...ids]));
    for (const row of rows) found.set(row.id, row);
    return found;
  }
}
