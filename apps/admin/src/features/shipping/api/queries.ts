import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  carrierAccountGet,
  carrierAccountList,
  countryList,
  integrationConnectionList,
  pickupPointSearch,
  type PICKUP_POINT_PROVIDERS,
  countrySubdivisionList,
  shippingMethodGet,
  shippingPackageList,
  shippingZoneCoverageCheck,
  shippingZoneGet,
  warehouseList,
} from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';

/** Reference data changes with a data version, not within a session. */
const REFERENCE_STALE_MS = 3_600_000;

export function zoneQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, shippingZoneGet, { id }));
}

export function countriesQuery(client: ApiClientOptions, environmentId: string, locale: string) {
  return queryOptions({
    ...operationQueryOptions({ ...client, environmentId }, countryList, { locale }),
    staleTime: REFERENCE_STALE_MS,
  });
}

export function subdivisionsQuery(
  client: ApiClientOptions,
  environmentId: string,
  country: string,
  locale: string,
) {
  return queryOptions({
    ...operationQueryOptions({ ...client, environmentId }, countrySubdivisionList, {
      country_code: country,
      selectable: true,
      locale,
    }),
    staleTime: REFERENCE_STALE_MS,
  });
}

export function warehousesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, warehouseList, { first: 100 }),
  );
}

export function coverageQuery(client: ApiClientOptions, environmentId: string, channelId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, shippingZoneCoverageCheck, {
      channel_id: channelId,
    }),
  );
}

export function methodQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, shippingMethodGet, { id }),
  );
}

export function carrierQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, carrierAccountGet, { id }),
  );
}

/** Active shipping connections of F24, for binding a carrier account. */
export function shippingConnectionsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, integrationConnectionList, {
      category: 'shipping',
      status: 'active',
      first: 100,
    }),
  );
}

export type PickupSearch = {
  provider: (typeof PICKUP_POINT_PROVIDERS)[number];
  country: string;
  postal_code?: string;
  city?: string;
  types?: string;
  open_now?: boolean;
  cod?: boolean;
  is_24_7?: boolean;
};

/** The dashboard pickup point search (F17 §12.9). */
export function pickupPointSearchQuery(
  client: ApiClientOptions,
  environmentId: string,
  search: PickupSearch,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, pickupPointSearch, {
      ...search,
      radius_km: 5,
      limit: 50,
    }),
  );
}

/** The first 100 packages of the environment, in packing order (F17 §12.6). */
export function packagesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, shippingPackageList, { first: 100 }),
  );
}

/** The first 50 active carrier accounts, for the live-rate method editor (F17 §12.4). */
export function carrierAccountsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, carrierAccountList, { first: 50 }),
  );
}
