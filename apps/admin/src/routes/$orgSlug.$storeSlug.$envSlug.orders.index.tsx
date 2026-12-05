import { createFileRoute } from '@tanstack/react-router';
import { shellMessages } from '../app/messages';
import { requirePermission } from '../app/require-permission';
import { OrdersPage } from '../features/orders';
import { listSearchSchema } from '../shared/list';

/** List state in the URL (F25 8.2); the framework is F25.4, the data comes from F18. */
export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/orders/')({
  validateSearch: listSearchSchema,
  staticData: { title: shellMessages.pages.ordersTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'orders:read', shellMessages.pages.ordersTitle),
  component: OrdersPage,
});
