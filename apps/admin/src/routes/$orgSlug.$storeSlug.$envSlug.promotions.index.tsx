import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { PromotionsPage, discountsMessages } from '../features/discounts';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/promotions/')({
  validateSearch: listSearchSchema,
  staticData: { title: discountsMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'discounts:read', discountsMessages.title),
  component: PromotionsPage,
});
