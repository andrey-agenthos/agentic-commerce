import { translationCoverage, translationGet, translationList } from '@commerce/contracts';
import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions } from '@tanstack/react-query';

export function translationCoverageQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, translationCoverage, {}));
}

export type TranslationListParams = {
  entityType: string;
  locale: string;
  state?: string | undefined;
  search?: string | undefined;
  after?: string | undefined;
};

export function translationListQuery(
  client: ApiClientOptions,
  environmentId: string,
  params: TranslationListParams,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, translationList, {
      entity_type: params.entityType,
      locale: params.locale,
      ...(params.state ? { state: params.state as 'missing' } : {}),
      ...(params.search ? { search: params.search } : {}),
      ...(params.after ? { after: params.after } : {}),
      sort: 'name',
      first: 50,
    }),
  );
}

export function translationGetQuery(
  client: ApiClientOptions,
  environmentId: string,
  entityType: string,
  entityId: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, translationGet, {
      entity_type: entityType,
      entity_id: entityId,
    }),
  );
}
