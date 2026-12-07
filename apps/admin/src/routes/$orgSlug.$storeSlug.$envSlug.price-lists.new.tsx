import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { PriceListCreatePage, priceListMessages } from '../features/price-lists';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/price-lists/new')({
  staticData: { title: priceListMessages.createTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'price_lists:write', priceListMessages.createTitle),
  component: PriceListCreatePage,
});
