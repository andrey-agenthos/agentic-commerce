import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { hostedCheckoutReadiness, hostedCheckoutSettingsGet } from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';

export function hostedCheckoutSettingsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, hostedCheckoutSettingsGet, {}),
  );
}

export function hostedCheckoutReadinessQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, hostedCheckoutReadiness, {}),
  );
}
