import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  auditLogExport,
  auditLogGet,
  auditLogList,
  auditLogListForResource,
  auditLogVerifyIntegrity,
  type AuditFilter,
} from '@commerce/contracts';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { filterOfSearch, type AuditSearch } from '../lib/filters';

const PAGE = 50;

/** Pages of `audit_log.list`; the search (not the clock) is the key, `from` is resolved per fetch. */
export function auditEntriesQuery(client: ApiClientOptions, search: AuditSearch) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the organization in the key identifies it
  return infiniteQueryOptions({
    queryKey: [auditLogList.name, client.organization ?? null, search] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        client,
        auditLogList,
        {
          ...filterOfSearch(search),
          first: PAGE,
          include_total: false,
          ...(search.q?.trim() ? { search: search.q.trim() } : {}),
          ...(pageParam === undefined ? {} : { after: pageParam }),
        },
        { signal },
      ),
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}

export function auditEntryQuery(client: ApiClientOptions, id: string) {
  return queryOptions(operationQueryOptions(client, auditLogGet, { id }));
}

export type ResourceRef = { environmentId: string; resourceType: string; resourceId: string };

/** The History tab of an entity page (BR-F02-94). */
export function resourceHistoryQuery(client: ApiClientOptions, ref: ResourceRef) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the organization in the key identifies it
  return infiniteQueryOptions({
    queryKey: [
      auditLogListForResource.name,
      client.organization ?? null,
      ref.environmentId,
      ref.resourceType,
      ref.resourceId,
    ] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        client,
        auditLogListForResource,
        {
          environment_id: ref.environmentId,
          resource_type: ref.resourceType,
          resource_id: ref.resourceId,
          first: 20,
          include_total: false,
          ...(pageParam === undefined ? {} : { after: pageParam }),
        },
        { signal },
      ),
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}

export function startAuditExport(
  client: ApiClientOptions,
  input: { filter: AuditFilter; format: 'csv' | 'jsonl'; includeChanges: boolean },
) {
  return callOperation(client, auditLogExport, {
    ...input.filter,
    format: input.format,
    include_changes: input.includeChanges,
  });
}

export function verifyAuditMonth(client: ApiClientOptions, month: string) {
  return callOperation(client, auditLogVerifyIntegrity, { month });
}
