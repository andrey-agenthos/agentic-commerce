import { decodePublicId } from '@commerce/contracts';
import { sql, type SQL } from '@commerce/db';
import type { AttributeFilter, AttributeFilters } from '../products/ports.js';
import { assignmentTable, type OwnerKind } from './assignment-store.js';

/**
 * The attribute-value queries of the product and variant lists and of the facets (F06 §8.12.1),
 * over the assignment tables.
 *
 * On products a filter is evaluated at the level where the product's type assigns the attribute
 * (rule 3): a variant-level attribute matches through a variant, and all the variant-level
 * filters of one request must hold on the same variant (rule 4). An unknown attribute matches
 * nothing here; `ignored_filters` is the storefront handler's (`storefront.ts`).
 */
export class DatabaseAttributeFilters implements AttributeFilters {
  matching(
    owner: 'product' | 'variant',
    ownerId: SQL,
    filters: readonly AttributeFilter[],
    options: { channelId?: string } = {},
  ): SQL | null {
    if (filters.length === 0) return sql`true`;
    if (owner === 'variant') {
      return sql`(${sql.join(
        filters.map((filter) => holds('variant', ownerId, filter)),
        sql` and `,
      )})`;
    }
    const levelOf = (filter: AttributeFilter) => isVariantLevel(ownerId, filter);
    const onProduct = filters.map(
      (filter) => sql`(${holds('product', ownerId, filter)} or ${levelOf(filter)})`,
    );
    const anyVariantLevel = sql`(${sql.join(filters.map(levelOf), sql` or `)})`;
    const onVariant = sql`(not ${anyVariantLevel} or exists (
      select 1 from product_variant pv where pv.product_id = ${ownerId} and pv.deleted_at is null
        ${purchasable(sql`pv.id`, options.channelId)}
        and ${this.sameVariant(sql`pv.id`, ownerId, filters)}))`;
    return sql`(${sql.join(onProduct, sql` and `)} and ${onVariant})`;
  }

  /**
   * The filters that apply to variants hold on the variant `variantId` of the product
   * `productId` (rule 4); filters on product-level attributes are not its concern.
   */
  sameVariant(variantId: SQL, productId: SQL, filters: readonly AttributeFilter[]): SQL {
    if (filters.length === 0) return sql`true`;
    return sql`(${sql.join(
      filters.map(
        (filter) =>
          sql`(not ${isVariantLevel(productId, filter)} or ${holds('variant', variantId, filter)})`,
      ),
      sql` and `,
    )})`;
  }

  /** The count `product.missing_required_count` holds is what lists filter on. */
  missingRequired(): SQL | null {
    return null;
  }
}

/** The variants a shopper can buy in the channel. */
export function purchasable(variantId: SQL, channelId: string | undefined): SQL {
  if (channelId === undefined) return sql``;
  return sql`and exists (select 1 from variant_channel_listing l where l.variant_id = ${variantId}
    and l.channel_id = ${channelId}::uuid and l.price_amount is not null and l.is_available_for_purchase)`;
}

/** Whether the product's type assigns the filtered attribute at variant level. */
function isVariantLevel(productId: SQL, filter: AttributeFilter): SQL {
  return sql`exists (select 1 from attribute a join product_type_variant_attribute t on t.attribute_id = a.id
    join product pp on pp.product_type_id = t.product_type_id
    where pp.id = ${productId} and ${attributeCondition(filter.attribute)})`;
}

/** Whether the owner holds a value that satisfies the filter. */
export function holds(owner: OwnerKind, ownerId: SQL, filter: AttributeFilter): SQL {
  const table = assignmentTable(owner);
  const exists = (extra: SQL) =>
    sql`exists (select 1 from ${table.name} x
      join attribute a on a.id = x.attribute_id
      join attribute_value v on v.id = x.attribute_value_id
      where x.${table.owner} = ${ownerId} and ${attributeCondition(filter.attribute)} and ${extra})`;
  if (filter.is_set !== undefined) {
    return filter.is_set ? exists(sql`true`) : sql`not ${exists(sql`true`)}`;
  }
  if (filter.values !== undefined) {
    if (filter.match === 'all' && filter.values.length > 1) {
      return sql`(${sql.join(
        filter.values.map((token) => exists(valueCondition([token]))),
        sql` and `,
      )})`;
    }
    return exists(valueCondition(filter.values));
  }
  if (filter.boolean !== undefined) return exists(sql`v.boolean_value = ${filter.boolean}`);
  if (filter.base_range !== undefined) {
    const range = filter.base_range;
    return exists(
      sql`v.numeric_value_base is not null
        ${range.gte === undefined ? sql`` : sql`and v.numeric_value_base >= ${range.gte}::numeric`}
        ${range.lte === undefined ? sql`` : sql`and v.numeric_value_base <= ${range.lte}::numeric`}`,
    );
  }
  if (filter.range !== undefined) {
    return exists(
      sql`v.numeric_value is not null
        ${filter.range.gte === undefined ? sql`` : sql`and v.numeric_value >= ${filter.range.gte}::numeric`}
        ${filter.range.lte === undefined ? sql`` : sql`and v.numeric_value <= ${filter.range.lte}::numeric`}`,
    );
  }
  if (filter.date_range !== undefined) {
    return exists(
      sql`(v.date_value is not null or v.date_time_value is not null)
        ${filter.date_range.gte === undefined ? sql`` : sql`and coalesce(v.date_value, v.date_time_value::date) >= ${filter.date_range.gte}::date`}
        ${filter.date_range.lte === undefined ? sql`` : sql`and coalesce(v.date_value, v.date_time_value::date) <= ${filter.date_range.lte}::date`}`,
    );
  }
  return sql`true`;
}

/** `atr_…`, `slug:x`, `ext:x`, or a bare slug (current or previous), as the storefront sends it. */
function attributeCondition(reference: string): SQL {
  if (reference.startsWith('ext:')) return sql`a.external_reference = ${reference.slice(4)}`;
  const id = decodePublicId('atr', reference);
  if (id) return sql`a.id = ${id}::uuid`;
  const slug = reference.startsWith('slug:') ? reference.slice(5) : reference;
  return sql`(a.slug = ${slug} or ${slug} = any(a.previous_slugs))`;
}

function valueCondition(tokens: readonly string[]): SQL {
  const parts = tokens.map((token) => {
    if (token.startsWith('ext:')) return sql`v.external_reference = ${token.slice(4)}`;
    const id = decodePublicId('atv', token);
    if (id) return sql`v.id = ${id}::uuid`;
    const slug = token.startsWith('slug:') ? token.slice(5) : token;
    return sql`(v.slug = ${slug} or ${slug} = any(v.previous_slugs))`;
  });
  return parts.length === 0 ? sql`false` : sql`(${sql.join(parts, sql` or `)})`;
}
