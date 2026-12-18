import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { OrderSettingsPage, overviewMessages } from '../features/orders';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/orders/')({
  staticData: { title: overviewMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'channels:read', overviewMessages.title),
  component: OrderSettingsPage,
});
