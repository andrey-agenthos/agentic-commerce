import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { menuGet, pageGet, pageTypeList, seoSettingsGet } from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';

export function pageQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, pageGet, { id }));
}

export function pageTypesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, pageTypeList, { first: 100 }),
  );
}

export function menuQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, menuGet, { id }));
}

export function seoSettingsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, seoSettingsGet, {}));
}
