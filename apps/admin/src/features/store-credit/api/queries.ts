import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  discountSettingsGet,
  storeCreditAccountList,
  storeCreditTransactionList,
} from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';

type Client = ApiClientOptions & { environmentId: string };

/** The customer's accounts, one per currency (F13 §12.12 card). */
export function customerStoreCreditQuery(client: Client, customerId: string) {
  return queryOptions(
    operationQueryOptions(client, storeCreditAccountList, {
      filter: { customer_id: { eq: customerId } },
      first: 20,
    }),
  );
}

/** The 50 newest ledger entries of one account (the History drawer). */
export function storeCreditHistoryQuery(client: Client, accountId: string) {
  return queryOptions(
    operationQueryOptions(client, storeCreditTransactionList, {
      filter: { account_id: { eq: accountId } },
      first: 50,
    }),
  );
}

/** The store's reason codes and default expiry (`discount_settings`, needs discounts:read). */
export function storeCreditSettingsQuery(client: Client) {
  return queryOptions(operationQueryOptions(client, discountSettingsGet, {}));
}
