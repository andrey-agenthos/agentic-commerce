import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { shellMessages } from '../app/messages';
import { PageHeading } from '../app/pages/page-heading';
import { requirePermission } from '../app/require-permission';

/** List state in the URL (F25 8.2). F07/F11 mount the real list; F25.4 supplies the framework. */
const OrdersSearch = z.object({
  view: z.string().optional(),
  filter: z.string().optional(),
  sort: z.string().optional(),
  q: z.string().optional(),
  channel: z.string().optional(),
});

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/orders/')({
  validateSearch: OrdersSearch,
  staticData: { title: shellMessages.pages.ordersTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'orders:read', shellMessages.pages.ordersTitle),
  component: function OrdersRoute() {
    return <PageHeading title={shellMessages.pages.ordersTitle} />;
  },
});
