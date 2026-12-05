import { sql, type SQL } from '@commerce/db';
import { ALL, type ChannelScope, type Grant } from './grant.js';

/**
 * F02 §8.3: how a module restricts a list to the channels its caller may see. The module hands
 * the column that carries the channel (`sales_order.channel_id`) and the read code of the
 * resource; the result is a predicate to AND into the query, or `undefined` when the caller is
 * unrestricted. Aggregates apply it before aggregating.
 */
export function channelScopeOf(grant: Grant, readCode: string): ChannelScope | undefined {
  return grant.get(readCode);
}

export function channelPredicate(scope: ChannelScope | undefined, column: SQL): SQL | undefined {
  if (scope === undefined || scope === ALL) return undefined;
  const allowed = [...scope];
  if (allowed.length === 0) return sql`false`;
  const ids = sql.join(
    allowed.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  return sql`${column} = any(array[${ids}]::uuid[])`;
}

/** The allowed channel ids for search filters and exports (`channel_ids ∩ allowed ≠ ∅`), or `undefined`. */
export function allowedChannels(scope: ChannelScope | undefined): readonly string[] | undefined {
  return scope === undefined || scope === ALL ? undefined : [...scope];
}
