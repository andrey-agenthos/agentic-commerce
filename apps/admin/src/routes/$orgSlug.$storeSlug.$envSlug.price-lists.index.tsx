import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { PriceListsPage, priceListMessages } from '../features/price-lists';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/price-lists/')({
  validateSearch: listSearchSchema,
  staticData: { title: priceListMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'price_lists:read', priceListMessages.title),
  component: PriceListsPage,
});
