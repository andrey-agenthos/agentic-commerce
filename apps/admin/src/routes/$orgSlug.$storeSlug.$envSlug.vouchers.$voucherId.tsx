import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  VoucherPage,
  voucherMessages,
  voucherQuery,
  voucherSearchSchema,
} from '../features/discounts';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/vouchers/$voucherId')({
  validateSearch: voucherSearchSchema,
  staticData: { title: voucherMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'discounts:read', voucherMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(voucherQuery(context.api, context.environmentId, params.voucherId)),
  component: VoucherPage,
});
