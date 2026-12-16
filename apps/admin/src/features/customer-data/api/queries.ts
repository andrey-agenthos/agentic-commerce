import { attributeDefinitionList, eventDefinitionList } from '@commerce/contracts';
import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions } from '@tanstack/react-query';

export function attributeDefinitionsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, attributeDefinitionList, { first: 100 }),
  );
}

export type EventFilter = {
  kind?: 'behavioural' | 'page' | 'domain_projection' | 'custom' | undefined;
  search?: string | undefined;
};

export function eventDefinitionsQuery(
  client: ApiClientOptions,
  environmentId: string,
  filter: EventFilter = {},
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, eventDefinitionList, {
      first: 100,
      ...(filter.kind ? { kind: filter.kind } : {}),
      ...(filter.search ? { search: filter.search } : {}),
    }),
  );
}
