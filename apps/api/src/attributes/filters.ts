import { decodePublicId } from '@commerce/contracts';
import { sql, type SQL } from '@commerce/db';
import type { AttributeFilter, AttributeFilters } from '../products/ports.js';
import { assignmentTable } from './assignment-store.js';

/**
 * The attribute-value queries of the product and variant lists (F06 §8.12.1, §9.2.1), over the
 * assignment tables. An unknown attribute matches nothing here; `ignored_filters` is F06.9's.
 */
export class DatabaseAttributeFilters implements AttributeFilters {
  matching(
    owner: 'product' | 'variant',
    ownerId: SQL,
    filters: readonly AttributeFilter[],
  ): SQL | null {
    if (filters.length === 0) return sql`true`;
    const table = assignmentTable(owner);
    const parts = filters.map((filter) => {
      const exists = (extra: SQL) =>
        sql`exists (select 1 from ${table.name} x
          join attribute a on a.id = x.attribute_id
          join attribute_value v on v.id = x.attribute_value_id
          where x.${table.owner} = ${ownerId} and ${attributeCondition(filter.attribute)} and ${extra})`;
      if (filter.is_set !== undefined) {
        return filter.is_set ? exists(sql`true`) : sql`not ${exists(sql`true`)}`;
      }
      if (filter.values !== undefined) return exists(valueCondition(filter.values));
      if (filter.boolean !== undefined) return exists(sql`v.boolean_value = ${filter.boolean}`);
      if (filter.range !== undefined) {
        return exists(
          sql`v.numeric_value is not null
            ${filter.range.gte === undefined ? sql`` : sql`and v.numeric_value >= ${filter.range.gte}::numeric`}
            ${filter.range.lte === undefined ? sql`` : sql`and v.numeric_value <= ${filter.range.lte}::numeric`}`,
        );
      }
      if (filter.date_range !== undefined) {
        return exists(
          sql`v.date_value is not null
            ${filter.date_range.gte === undefined ? sql`` : sql`and v.date_value >= ${filter.date_range.gte}::date`}
            ${filter.date_range.lte === undefined ? sql`` : sql`and v.date_value <= ${filter.date_range.lte}::date`}`,
        );
      }
      return sql`true`;
    });
    return sql`(${sql.join(parts, sql` and `)})`;
  }

  /** The count `product.missing_required_count` holds is what lists filter on. */
  missingRequired(): SQL | null {
    return null;
  }
}

function attributeCondition(reference: string): SQL {
  if (reference.startsWith('slug:')) {
    const slug = reference.slice(5);
    return sql`(a.slug = ${slug} or ${slug} = any(a.previous_slugs))`;
  }
  if (reference.startsWith('ext:')) return sql`a.external_reference = ${reference.slice(4)}`;
  const id = decodePublicId('atr', reference);
  return id ? sql`a.id = ${id}::uuid` : sql`false`;
}

function valueCondition(tokens: readonly string[]): SQL {
  const parts = tokens.map((token) => {
    if (token.startsWith('slug:')) {
      const slug = token.slice(5);
      return sql`(v.slug = ${slug} or ${slug} = any(v.previous_slugs))`;
    }
    if (token.startsWith('ext:')) return sql`v.external_reference = ${token.slice(4)}`;
    const id = decodePublicId('atv', token);
    return id ? sql`v.id = ${id}::uuid` : sql`false`;
  });
  return parts.length === 0 ? sql`false` : sql`(${sql.join(parts, sql` or `)})`;
}
