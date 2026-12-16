import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  VoucherCreatePage,
  voucherCreateSearchSchema,
  voucherMessages,
} from '../features/discounts';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/vouchers/new')({
  validateSearch: voucherCreateSearchSchema,
  staticData: { title: voucherMessages.createTitle },
  beforeLoad: ({ context }) => requirePermission(context, 'discounts:write', voucherMessages.title),
  component: VoucherCreatePage,
});
