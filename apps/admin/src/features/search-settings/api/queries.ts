import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  categoryGet,
  categoryTree,
  searchAnalyticsBrowse,
  searchAnalyticsQuery,
  searchAnalyticsSummary,
  searchIndexList,
  searchMerchandisingRuleGet,
  searchMerchandisingRuleList,
  searchRedirectList,
  searchSettingsGet,
  searchSynonymList,
} from '@commerce/contracts';
import { allOf } from '../../../shared/list';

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
    ...(Object.keys(where).length > 0 ? { filter: allOf(where) } : {}),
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
    ...(Object.keys(where).length > 0 ? { filter: allOf(where) } : {}),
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

/** The range of Search insights: the last `days` (store time) or fixed dates, a channel, a locale. */
export type AnalyticsRange = {
  days?: number;
  from?: string;
  to?: string;
  channel?: string;
  locale?: string;
};

/** F22 §12.7: totals, top, zero-result and low-CTR queries. */
export function searchSummaryQuery(api: ApiClientOptions, range: AnalyticsRange) {
  return operationQueryOptions(api, searchAnalyticsSummary, { ...range, limit: 50 });
}

/** F22 §12.7: one query. */
export function searchQueryDetailQuery(
  api: ApiClientOptions,
  range: AnalyticsRange,
  query: string,
) {
  return operationQueryOptions(api, searchAnalyticsQuery, { ...range, query });
}

/** F22 §12.7: the listings and their filters. */
export function searchBrowseQuery(api: ApiClientOptions, range: AnalyticsRange) {
  return operationQueryOptions(api, searchAnalyticsBrowse, { ...range, limit: 50 });
}
