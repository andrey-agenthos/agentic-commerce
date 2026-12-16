import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  PromotionCreatePage,
  discountsMessages,
  promotionCreateSearchSchema,
} from '../features/discounts';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/promotions/new')({
  validateSearch: promotionCreateSearchSchema,
  staticData: { title: discountsMessages.createTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'discounts:write', discountsMessages.createTitle),
  component: PromotionCreatePage,
});
