import {
  integrationConnectionGet,
  integrationConnectionList,
  integrationDefinitionGet,
  integrationDefinitionList,
  integrationLogList,
  type IntegrationCategory,
} from '@commerce/contracts';
import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions } from '@tanstack/react-query';

export type CatalogFilters = {
  category?: IntegrationCategory | undefined;
  region?: string | undefined;
  search?: string | undefined;
};

const PAGE = 100;

/** The catalog (F24 §12.1): filters go to the server, which does the category, region and name match. */
export function integrationDefinitionsQuery(
  client: ApiClientOptions,
  environmentId: string,
  filters: CatalogFilters = {},
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, integrationDefinitionList, {
      first: PAGE,
      ...(filters.category ? { category: filters.category } : {}),
      ...(filters.region ? { region: filters.region } : {}),
      ...(filters.search ? { search: filters.search } : {}),
    }),
  );
}

export function integrationDefinitionQuery(
  client: ApiClientOptions,
  environmentId: string,
  key: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, integrationDefinitionGet, { key }),
  );
}

export function integrationConnectionsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, integrationConnectionList, {
      first: PAGE,
    }),
  );
}

export function integrationConnectionQuery(
  client: ApiClientOptions,
  environmentId: string,
  id: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, integrationConnectionGet, { id }),
  );
}

export function integrationLogsQuery(
  client: ApiClientOptions,
  environmentId: string,
  connectionId: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, integrationLogList, {
      connection_id: connectionId,
      first: 50,
    }),
  );
}

/** Prefix of every connection list key, so one invalidation refreshes the list whatever its filters. */
export const CONNECTION_LIST_KEY = [integrationConnectionList.name] as const;
export const CONNECTION_GET_KEY = [integrationConnectionGet.name] as const;
