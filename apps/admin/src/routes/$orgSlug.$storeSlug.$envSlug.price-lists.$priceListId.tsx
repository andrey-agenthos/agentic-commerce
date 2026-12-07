import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { requirePermission } from '../app/require-permission';
import { PriceListPage, priceListMessages, priceListQuery } from '../features/price-lists';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/price-lists/$priceListId')({
  // The tab is URL state (05 §1 principle 2).
  validateSearch: z.object({
    tab: z.enum(['general', 'assignments', 'prices', 'preview']).optional(),
  }),
  staticData: { title: priceListMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'price_lists:read', priceListMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(
      priceListQuery(context.api, context.environmentId, params.priceListId),
    ),
  component: PriceListPage,
});
