import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { NotifyMePage, inventoryMessages } from '../features/inventory';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/inventory/notify-me')({
  staticData: { title: inventoryMessages.notifyMe.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'inventory:read', inventoryMessages.notifyMe.title),
  component: NotifyMePage,
});
