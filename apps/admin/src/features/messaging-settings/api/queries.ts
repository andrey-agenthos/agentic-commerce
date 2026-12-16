import {
  integrationConnectionList,
  messagingChannelConfigList,
  senderIdentityList,
} from '@commerce/contracts';
import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions } from '@tanstack/react-query';

export function channelConfigsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, messagingChannelConfigList, { first: 100 }),
  );
}

export function senderIdentitiesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, senderIdentityList, { first: 100 }),
  );
}

/** Active F24 connections of a channel's category, for the "Add provider" form. */
export function messagingConnectionsQuery(
  client: ApiClientOptions,
  environmentId: string,
  category: 'email' | 'sms' | 'push' | 'whatsapp' | 'viber' | 'chat',
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, integrationConnectionList, {
      first: 100,
      category,
      status: 'active',
    }),
  );
}
