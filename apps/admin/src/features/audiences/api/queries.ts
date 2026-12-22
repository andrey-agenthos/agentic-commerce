import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  categoryList,
  customerGroupList,
  productList,
  segmentGet,
  segmentList,
  segmentPreview,
  type AudienceDefinition,
} from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';

export function segmentsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, segmentList, { first: 100 }),
  );
}

export function segmentQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, segmentGet, { id }));
}

/** The live count of the rule being edited (§12.6). */
export function previewQuery(
  client: ApiClientOptions,
  environmentId: string,
  definition: AudienceDefinition,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, segmentPreview, { definition }),
  );
}

export function productSearchQuery(
  client: ApiClientOptions,
  environmentId: string,
  search: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, productList, {
      first: 20,
      ...(search === '' ? {} : { search }),
    }),
  );
}

export function categorySearchQuery(
  client: ApiClientOptions,
  environmentId: string,
  search: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, categoryList, {
      first: 100,
      ...(search === '' ? {} : { search }),
    }),
  );
}

export function groupOptionsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, customerGroupList, { first: 100 }),
  );
}
