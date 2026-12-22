import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  broadcastGet,
  broadcastList,
  broadcastPreviewAudience,
  broadcastStats,
} from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';

export function broadcastsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, broadcastList, { first: 100 }),
  );
}

export function broadcastQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, broadcastGet, { id }));
}

export function broadcastStatsQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, broadcastStats, { id }));
}

/** Who would receive it, asked when the last step is shown. */
export function audienceCheckQuery(
  client: ApiClientOptions,
  environmentId: string,
  segmentIds: string[],
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, broadcastPreviewAudience, {
      audience: { include_segment_ids: segmentIds },
    }),
  );
}
