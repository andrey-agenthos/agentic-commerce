import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { merchandisingSettingsGet } from '@commerce/contracts';

/** F11 §5.14 settings of the environment `api` is scoped to. */
export function merchandisingSettingsQuery(api: ApiClientOptions) {
  return operationQueryOptions(api, merchandisingSettingsGet, {});
}
