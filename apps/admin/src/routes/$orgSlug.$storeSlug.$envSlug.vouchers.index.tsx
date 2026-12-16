import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { VouchersPage, voucherMessages } from '../features/discounts';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/vouchers/')({
  validateSearch: listSearchSchema,
  staticData: { title: voucherMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'discounts:read', voucherMessages.title),
  component: VouchersPage,
});
