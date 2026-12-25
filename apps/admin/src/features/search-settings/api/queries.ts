import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  categoryGet,
  categoryTree,
  searchAnalyticsSummary,
  searchIndexList,
  searchMerchandisingRuleGet,
  searchMerchandisingRuleList,
  searchRedirectList,
  searchSettingsGet,
  searchSynonymList,
} from '@commerce/contracts';

/** The effective settings of the environment default (`null`) or of a channel. */
export function searchSettingsQuery(api: ApiClientOptions, channel: string | null) {
  return operationQueryOptions(api, searchSettingsGet, channel === null ? {} : { channel });
}

export type SynonymFilter = { search?: string; locale?: string; type?: string };

export function synonymsQuery(api: ApiClientOptions, filter: SynonymFilter) {
  const where: Record<string, unknown> = {};
  if (filter.locale) where['locale'] = { eq: filter.locale };
  if (filter.type) where['type'] = { eq: filter.type };
  return operationQueryOptions(api, searchSynonymList, {
    first: 100,
    ...(filter.search ? { search: filter.search } : {}),
    ...(Object.keys(where).length > 0 ? { filter: where } : {}),
  });
}

export function redirectsQuery(api: ApiClientOptions, search?: string) {
  return operationQueryOptions(api, searchRedirectList, {
    first: 100,
    ...(search ? { search } : {}),
  });
}

export type RuleFilter = { search?: string; status?: string; trigger?: string; live?: boolean };

export function rulesQuery(api: ApiClientOptions, filter: RuleFilter) {
  const where: Record<string, unknown> = {};
  if (filter.status) where['status'] = { eq: filter.status };
  if (filter.trigger) where['trigger_type'] = { eq: filter.trigger };
  return operationQueryOptions(api, searchMerchandisingRuleList, {
    first: 100,
    ...(filter.search ? { search: filter.search } : {}),
    ...(Object.keys(where).length > 0 ? { filter: where } : {}),
    ...(filter.live ? { live_now: true } : {}),
  });
}

export function ruleQuery(api: ApiClientOptions, id: string) {
  return operationQueryOptions(api, searchMerchandisingRuleGet, { id });
}

export function indexesQuery(api: ApiClientOptions) {
  return operationQueryOptions(api, searchIndexList, { first: 100 });
}

export function categoryTreeQuery(api: ApiClientOptions) {
  return operationQueryOptions(api, categoryTree, {});
}

export function categoryQuery(api: ApiClientOptions, id: string) {
  return operationQueryOptions(api, categoryGet, { id });
}

/** F22 §12.7: the summary of the last `days` (store time), of one channel or all. */
export function searchAnalyticsQuery(api: ApiClientOptions, days: number, channel: string | null) {
  return operationQueryOptions(api, searchAnalyticsSummary, {
    days,
    limit: 50,
    ...(channel === null ? {} : { channel }),
  });
}
