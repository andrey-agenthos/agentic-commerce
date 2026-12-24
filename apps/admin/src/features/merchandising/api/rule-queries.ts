import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  merchandisingJobGet,
  merchandisingJobList,
  relationRuleGet,
  relationRuleList,
} from '@commerce/contracts';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import type { RuleFilters, JobFilters } from '../lib/rule-search';

type Filter = Record<string, { eq: string }>;
function filterOf(entries: Record<string, string | undefined>): Filter | undefined {
  const filter: Filter = {};
  for (const [field, value] of Object.entries(entries)) {
    if (value !== undefined) filter[field] = { eq: value };
  }
  return Object.keys(filter).length === 0 ? undefined : filter;
}

/** `relation_rule.list` (§12.4), highest priority first, with the status / type / template filters. */
export function rulesQuery(client: ApiClientOptions, environmentId: string, filters: RuleFilters) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return infiniteQueryOptions({
    queryKey: [relationRuleList.name, environmentId, filters] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => {
      const filter = filterOf({
        status: filters.status,
        relation_type: filters.type,
        template_key: filters.template,
      });
      return callOperation(
        { ...client, environmentId },
        relationRuleList,
        {
          first: 50,
          ...(filter === undefined ? {} : { filter }),
          ...(pageParam === undefined ? {} : { after: pageParam }),
        },
        { signal },
      );
    },
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}

/** One rule (`relation_rule.get`); null when it is gone. */
export function ruleQuery(client: ApiClientOptions, environmentId: string, id: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [relationRuleGet.name, environmentId, id] as const,
    queryFn: async ({ signal }) => {
      try {
        return await callOperation(
          { ...client, environmentId },
          relationRuleGet,
          { id },
          { signal },
        );
      } catch (error) {
        if (error instanceof ApiRequestError && error.status === 404) return null;
        throw error;
      }
    },
  });
}

/** `merchandising_job.list`, newest first, by status and rule. */
export function jobsQuery(client: ApiClientOptions, environmentId: string, filters: JobFilters) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return infiniteQueryOptions({
    queryKey: [merchandisingJobList.name, environmentId, filters] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => {
      const filter = filterOf({ status: filters.status, rule_id: filters.rule });
      return callOperation(
        { ...client, environmentId },
        merchandisingJobList,
        {
          first: 50,
          ...(filter === undefined ? {} : { filter }),
          ...(pageParam === undefined ? {} : { after: pageParam }),
        },
        { signal },
      );
    },
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}

/** One job run (`merchandising_job.get`). */
export function jobQuery(client: ApiClientOptions, environmentId: string, id: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [merchandisingJobGet.name, environmentId, id] as const,
    queryFn: ({ signal }) =>
      callOperation({ ...client, environmentId }, merchandisingJobGet, { id }, { signal }),
  });
}
