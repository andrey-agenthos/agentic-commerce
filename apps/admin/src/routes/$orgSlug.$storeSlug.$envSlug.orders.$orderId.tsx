import { createFileRoute } from '@tanstack/react-router';
import { shellMessages } from '../app/messages';
import { requirePermission } from '../app/require-permission';
import { OrderPage, orderQuery } from '../features/orders';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/orders/$orderId')({
  staticData: { title: shellMessages.pages.ordersTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'orders:read', shellMessages.pages.ordersTitle),
  loader: ({ context, params }) =>
    context.queryClient.query(orderQuery(context.api, context.environmentId, params.orderId)),
  component: OrderPage,
});
