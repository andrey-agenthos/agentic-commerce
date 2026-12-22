import {
  automationSettingsGet,
  frequencyCapPolicyList,
  integrationConnectionList,
  messagingChannelConfigList,
  senderIdentityList,
  subscriptionTopicList,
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

/** F19.8 topics of the environment in display order, archived ones included. */
export function subscriptionTopicsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, subscriptionTopicList, {
      first: 100,
      status: 'all',
    }),
  );
}

export function automationSettingsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, automationSettingsGet, {}),
  );
}

/** F19.35 message limits (frequency caps); the list call creates the suggested ones. */
export function frequencyCapsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, frequencyCapPolicyList, { first: 100 }),
  );
}
