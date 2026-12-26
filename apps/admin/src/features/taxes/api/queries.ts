import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  assetGet,
  channelList,
  channelTaxConfigGet,
  countryGet,
  countryList,
  CUSTOMER_STATUS_VALUES,
  customerGroupList,
  customerList,
  taxAppListAvailable,
  taxClassList,
  taxConfigurationGet,
  taxExemptionGet,
  taxExemptionList,
  taxRateList,
  vatValidationHistory,
  type Customer,
} from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';
import type { z } from 'zod';

export type Client = ApiClientOptions & { environmentId: string };

export function taxClassesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, taxClassList, {}));
}

export function taxRatesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, taxRateList, {}));
}

export function channelTaxConfigQuery(
  client: ApiClientOptions,
  environmentId: string,
  channelId: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, channelTaxConfigGet, {
      channel_id: channelId,
    }),
  );
}

export function taxAppsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, taxAppListAvailable, {}));
}

export function simulatorChannelsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, channelList, {}));
}

export function taxConfigurationQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, taxConfigurationGet, {}));
}

export type ExemptionFilters = z.input<typeof taxExemptionList.input>;

export function exemptionsQuery(client: Client, filters: ExemptionFilters) {
  return queryOptions(operationQueryOptions(client, taxExemptionList, filters));
}

export function exemptionQuery(client: Client, id: string) {
  return queryOptions(operationQueryOptions(client, taxExemptionGet, { id }));
}

export function countriesQuery(client: Client) {
  return queryOptions(operationQueryOptions(client, countryList, {}));
}

/** A country with its regions; empty when it has no closed list. */
export function countryQuery(client: Client, code: string) {
  return queryOptions(operationQueryOptions(client, countryGet, { id: code }));
}

export function certificateQuery(client: Client, id: string) {
  return queryOptions(operationQueryOptions(client, assetGet, { id }));
}

export function vatHistoryQuery(client: Client, vatId: string) {
  return queryOptions(operationQueryOptions(client, vatValidationHistory, { vat_id: vatId }));
}

export const customerLabel = (
  row: Pick<Customer, 'first_name' | 'last_name' | 'company_name' | 'email'>,
) => row.company_name ?? ([row.first_name, row.last_name].filter(Boolean).join(' ') || row.email);

const PAGE = 100;

/** The names of the customers and groups the exemptions are about, by id. */
export function subjectNamesQuery(client: Client, customerIds: readonly string[], groups: boolean) {
  const ids = [...new Set(customerIds)].sort();
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-20: the client is the session's, the environment scopes the key
  return queryOptions({
    queryKey: ['tax-exemption-subjects', client.environmentId, ids, groups] as const,
    queryFn: async ({ signal }) => {
      const names: Record<string, string> = {};
      const chunks = Array.from({ length: Math.ceil(ids.length / PAGE) }, (_, index) =>
        ids.slice(index * PAGE, (index + 1) * PAGE),
      );
      const pages = await Promise.all(
        chunks.map((chunk) =>
          callOperation(
            client,
            customerList,
            {
              first: PAGE,
              status: [...CUSTOMER_STATUS_VALUES],
              filter: JSON.stringify({ id: { in: chunk } }),
            },
            { signal },
          ),
        ),
      );
      for (const row of pages.flatMap((page) => page.items)) names[row.id] = customerLabel(row);
      let after: string | undefined;
      let more = groups;
      while (more) {
        const page = await callOperation(
          client,
          customerGroupList,
          { first: PAGE, ...(after === undefined ? {} : { after }) },
          { signal },
        );
        for (const row of page.items) names[row.id] = row.name;
        after = page.page_info.end_cursor ?? undefined;
        more = page.page_info.has_next_page && after !== undefined;
      }
      return names;
    },
  });
}
