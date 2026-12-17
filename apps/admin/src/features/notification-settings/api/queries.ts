import { notificationSettingList } from '@commerce/contracts';
import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions } from '@tanstack/react-query';

/** The effective notification settings (store-wide, or with one sales channel's overrides). */
export function notificationSettingsQuery(
  client: ApiClientOptions,
  environmentId: string,
  salesChannelId?: string,
) {
  return queryOptions(
    operationQueryOptions(
      { ...client, environmentId },
      notificationSettingList,
      salesChannelId === undefined ? {} : { sales_channel_id: salesChannelId },
    ),
  );
}
