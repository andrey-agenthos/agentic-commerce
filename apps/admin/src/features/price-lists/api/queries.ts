import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  channelPriceLockList,
  channelPriceRuleGet,
  channelPriceRuleList,
  channelPriceRuleRunList,
  priceListEntryList,
  priceListGet,
} from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';

export function priceListQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, priceListGet, { id }));
}

/** The entries of a list, oldest first, `limit` at a time ("Show more" raises it). */
export function priceListEntriesQuery(
  client: ApiClientOptions,
  environmentId: string,
  priceListId: string,
  limit: number,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, priceListEntryList, {
      price_list_id: priceListId,
      first: limit,
    }),
  );
}

// Channel pricing (F12 §12.10).

export function channelPriceRulesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, channelPriceRuleList, {}),
  );
}

export function channelPriceRuleQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, channelPriceRuleGet, { id }),
  );
}

export function channelPriceRuleRunsQuery(
  client: ApiClientOptions,
  environmentId: string,
  ruleId: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, channelPriceRuleRunList, {
      rule_id: ruleId,
      first: 50,
    }),
  );
}

export function channelPriceLocksQuery(
  client: ApiClientOptions,
  environmentId: string,
  channelId: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, channelPriceLockList, {
      channel_id: channelId,
      first: 500,
    }),
  );
}
