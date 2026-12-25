import { encodePublicId, type attributeUsage } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import type { OperationHandler } from '../gateway/handlers.js';
import type { AttributeDependencies } from './ports.js';
import { environmentOf, findAttribute } from './support.js';

/** `attribute.usage` (F06 §9.2.1): the types that assign the attribute and the owners that hold it. */
export function usageHandler(deps: AttributeDependencies): OperationHandler<typeof attributeUsage> {
  return async (input, context) => {
    const environment = environmentOf(context);
    const row = await findAttribute(environment.id, input.id);
    const types = await db.execute<{
      id: string;
      name: string;
      level: 'product' | 'variant';
      selection: boolean;
      override: boolean | null;
      products: number;
    }>(
      sql`select t.id, t.name, a.level, a.selection, a.override,
          (select count(*) from product p
            where p.product_type_id = t.id and p.deleted_at is null)::int as products
        from (
          select product_type_id, 'product' as level, false as selection,
              value_required_override as override
            from product_type_attribute where attribute_id = ${row.id}::uuid
          union all
          select product_type_id, 'variant', is_variant_selection, value_required_override
            from product_type_variant_attribute where attribute_id = ${row.id}::uuid
        ) a join product_type t on t.id = a.product_type_id
        order by t.name, t.id`,
    );
    const pageTypes = await db.execute<{ id: string; name: string }>(
      sql`select t.id, t.name from page_type_attribute a join page_type t on t.id = a.page_type_id
        where a.attribute_id = ${row.id}::uuid order by t.name, t.id`,
    );
    // Products, variants and pages in the trash do not count.
    const owners = await db.execute<{
      products: number;
      variants: number;
      pages: number;
      published: number;
    }>(
      sql`with own as (
          select p.id, p.status from product p
            where p.deleted_at is null and exists (select 1 from product_attribute_value x
              where x.product_id = p.id and x.attribute_id = ${row.id}::uuid)
        ), var as (
          select v.id, p.id as product_id, p.status from product_variant v
            join product p on p.id = v.product_id
            where v.deleted_at is null and p.deleted_at is null
              and exists (select 1 from variant_attribute_value x
                where x.variant_id = v.id and x.attribute_id = ${row.id}::uuid)
        )
        select (select count(*) from own)::int as products,
          (select count(*) from var)::int as variants,
          (select count(*) from page g where g.deleted_at is null and exists (
            select 1 from page_attribute_value x
              where x.page_id = g.id and x.attribute_id = ${row.id}::uuid))::int as pages,
          (select count(*) from (select id from own where status = 'active'
            union select product_id from var where status = 'active') s)::int as published`,
    );
    const counts = owners.rows[0];
    return {
      product_types: types.rows.map((type) => ({
        id: encodePublicId('pty', type.id),
        name: type.name,
        level: type.level,
        is_variant_selection: type.selection,
        required: type.selection || (type.override ?? row.value_required),
        product_count: type.products,
      })),
      page_types: pageTypes.rows.map((type) => ({
        id: encodePublicId('ptp', type.id),
        name: type.name,
      })),
      products: counts?.products ?? 0,
      variants: counts?.variants ?? 0,
      pages: counts?.pages ?? 0,
      published_products: counts?.published ?? 0,
      references: await deps.schemaChange.references(row.environment_id, [row.id]),
    };
  };
}
