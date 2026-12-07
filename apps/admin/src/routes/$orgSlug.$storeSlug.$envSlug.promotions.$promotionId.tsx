import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { PromotionPage, discountsMessages, promotionQuery } from '../features/discounts';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/promotions/$promotionId')({
  staticData: { title: discountsMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'discounts:read', discountsMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(
      promotionQuery(context.api, context.environmentId, params.promotionId),
    ),
  component: PromotionPage,
});
