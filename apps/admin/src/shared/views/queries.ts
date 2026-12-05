import { savedViewList, type SavedViewResource } from '@commerce/contracts';
import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions } from '@tanstack/react-query';

export function savedViewsQuery(
  api: ApiClientOptions,
  environmentId: string,
  resourceKey: SavedViewResource,
) {
  return queryOptions(
    operationQueryOptions({ ...api, environmentId }, savedViewList, {
      resource_key: resourceKey,
      include_system: true,
    }),
  );
}
