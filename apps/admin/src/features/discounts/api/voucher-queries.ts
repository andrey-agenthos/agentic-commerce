import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  discountCodeBatchList,
  voucherCodeList,
  voucherGet,
  voucherRedemptions,
  type VOUCHER_CODE_STATES,
} from '@commerce/contracts';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { allOf } from '../../../shared/list';

type Client = ApiClientOptions & { environmentId: string };
const PAGE = 50;

export function voucherQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, voucherGet, { id }));
}

export type CodeFilter = {
  search: string;
  state: (typeof VOUCHER_CODE_STATES)[number] | '';
  batchId: string;
};

/** The codes of a voucher, newest first, 50 at a time (F13 §12.5 code manager). */
export function voucherCodesQuery(client: Client, voucherId: string, filter: CodeFilter) {
  const conditions: Record<string, unknown> = {
    ...(filter.state === '' ? {} : { state: { eq: filter.state } }),
    ...(filter.batchId === '' ? {} : { batch_id: { eq: filter.batchId } }),
  };
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return infiniteQueryOptions({
    queryKey: [voucherCodeList.name, client.environmentId, voucherId, filter] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        client,
        voucherCodeList,
        {
          voucher_id: voucherId,
          first: PAGE,
          include_total: true,
          ...(filter.search.trim() === '' ? {} : { search: filter.search.trim() }),
          ...(Object.keys(conditions).length === 0 ? {} : { filter: allOf(conditions) }),
          ...(pageParam === undefined ? {} : { after: pageParam }),
        },
        { signal },
      ),
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}

/** The generation and import batches of a voucher. */
export function voucherBatchesQuery(client: Client, voucherId: string) {
  return queryOptions(
    operationQueryOptions(client, discountCodeBatchList, {
      first: 100,
      filter: { voucher_id: { eq: voucherId } },
    }),
  );
}

/** Reservations and redemptions of a voucher, newest first. */
export function voucherRedemptionsQuery(client: Client, voucherId: string, status: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return infiniteQueryOptions({
    queryKey: [voucherRedemptions.name, client.environmentId, voucherId, status] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        client,
        voucherRedemptions,
        {
          voucher_id: voucherId,
          first: PAGE,
          ...(status === '' ? {} : { filter: { status: { eq: status } } }),
          ...(pageParam === undefined ? {} : { after: pageParam }),
        },
        { signal },
      ),
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}
