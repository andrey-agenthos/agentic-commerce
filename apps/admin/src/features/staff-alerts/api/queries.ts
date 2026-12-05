import { staffAlertTypeList, staffNotificationPreferenceList } from '@commerce/contracts';
import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions } from '@tanstack/react-query';

export function staffAlertTypesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, staffAlertTypeList, {}));
}

export function staffPreferencesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, staffNotificationPreferenceList, {}),
  );
}
