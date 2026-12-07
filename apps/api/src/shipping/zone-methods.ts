import { db, newId, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import { encodePublicId } from '@commerce/contracts';

// The seam between zones (F17.1) and their methods (F17.2): summaries for the zone pages and the
// copy that `shipping_zone.duplicate` makes.

export type MethodSummary = {
  id: string;
  name: string;
  fulfillment_type: string;
  rate_type: string;
  is_active: boolean;
};

export async function methodSummaries(
  zoneIds: readonly string[],
): Promise<Map<string, MethodSummary[]>> {
  const out = new Map<string, MethodSummary[]>();
  if (zoneIds.length === 0) return out;
  const list = sql.join(
    zoneIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const rows = await db.execute<{
    id: string;
    shipping_zone_id: string;
    name: string;
    fulfillment_type: string;
    rate_type: string;
    is_active: boolean;
  }>(sql`select id, shipping_zone_id, name, fulfillment_type, rate_type, is_active
    from shipping_method where shipping_zone_id in (${list}) order by sort, name`);
  for (const row of rows.rows) {
    const items = out.get(row.shipping_zone_id) ?? [];
    items.push({
      id: encodePublicId('shm', row.id),
      name: row.name,
      fulfillment_type: row.fulfillment_type,
      rate_type: row.rate_type,
      is_active: row.is_active,
    });
    out.set(row.shipping_zone_id, items);
  }
  return out;
}

/**
 * `shipping_zone.duplicate` copies the methods of the source zone with their translations, postal
 * rules and exclusions. Listings and tiers follow only for channels the new zone is assigned to.
 */
export async function copyZoneMethods(
  sourceZoneId: string,
  targetZoneId: string,
  context: OperationContext,
): Promise<void> {
  const methods = await db
    .select()
    .from(schema.shippingMethod)
    .where(sql`${schema.shippingMethod.shipping_zone_id} = ${sourceZoneId}`);
  const channels = await db.execute<{ channel_id: string }>(
    sql`select channel_id from shipping_zone_channel where shipping_zone_id = ${targetZoneId}`,
  );
  const channelIds = channels.rows.map((row) => row.channel_id);
  for (const method of methods) {
    const id = newId();
    await db.insert(schema.shippingMethod).values({
      ...method,
      id,
      shipping_zone_id: targetZoneId,
      external_reference: null,
      version: 1,
      created_at: new Date(),
      updated_at: new Date(),
      created_by_type: context.principal.actor.type,
      created_by_id: context.principal.actor.id,
      updated_by_type: context.principal.actor.type,
      updated_by_id: context.principal.actor.id,
    });
    await db.execute(sql`insert into shipping_method_translation
        (environment_id, shipping_method_id, locale, name, description, translated_by, status, source_hash)
      select environment_id, ${id}::uuid, locale, name, description, translated_by, status, source_hash
      from shipping_method_translation where shipping_method_id = ${method.id}`);
    await db.execute(sql`insert into shipping_method_postal_rule
        (id, environment_id, shipping_method_id, country, inclusion, pattern, note)
      select gen_random_uuid(), environment_id, ${id}::uuid, country, inclusion, pattern, note
      from shipping_method_postal_rule where shipping_method_id = ${method.id}`);
    await db.execute(sql`insert into shipping_method_excluded_product
        (environment_id, shipping_method_id, product_id, created_by_type, created_by_id)
      select environment_id, ${id}::uuid, product_id, created_by_type, created_by_id
      from shipping_method_excluded_product where shipping_method_id = ${method.id}`);
    for (const channelId of channelIds) {
      await db.execute(sql`insert into shipping_method_channel_listing
          (id, environment_id, shipping_method_id, channel_id, currency, price_amount, additional_item_amount,
           min_order_value_amount, max_order_value_amount, free_above_amount, handling_fee_amount,
           fallback_price_amount, is_enabled)
        select gen_random_uuid(), environment_id, ${id}::uuid, channel_id, currency, price_amount, additional_item_amount,
           min_order_value_amount, max_order_value_amount, free_above_amount, handling_fee_amount,
           fallback_price_amount, is_enabled
        from shipping_method_channel_listing where shipping_method_id = ${method.id} and channel_id = ${channelId}`);
      await db.execute(sql`insert into shipping_method_rate_tier
          (id, environment_id, shipping_method_id, channel_id, basis, min_value, max_value, destination_country,
           destination_subdivision, destination_postal_pattern, price_amount, per_unit_amount, per_unit_size,
           currency, sort)
        select gen_random_uuid(), environment_id, ${id}::uuid, channel_id, basis, min_value, max_value, destination_country,
           destination_subdivision, destination_postal_pattern, price_amount, per_unit_amount, per_unit_size,
           currency, sort
        from shipping_method_rate_tier where shipping_method_id = ${method.id} and channel_id = ${channelId}`);
    }
  }
}
