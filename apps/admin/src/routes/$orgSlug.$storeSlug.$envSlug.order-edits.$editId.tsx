import { createFileRoute } from '@tanstack/react-router';
import { shellMessages } from '../app/messages';
import { requirePermission } from '../app/require-permission';
import { OrderEditPage, orderEditQuery } from '../features/orders';

/** F18 §12.7 the edit order mode of one open edit. */
export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/order-edits/$editId')({
  staticData: { title: shellMessages.pages.ordersTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'orders:edit', shellMessages.pages.ordersTitle),
  loader: ({ context, params }) =>
    context.queryClient.query(orderEditQuery(context.api, context.environmentId, params.editId)),
  component: OrderEditPage,
});
