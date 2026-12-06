import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { ReasonsPage, inventoryMessages } from '../features/inventory';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/inventory-reasons')({
  staticData: { title: inventoryMessages.reasons.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'inventory:read', inventoryMessages.reasons.title),
  component: ReasonsPage,
});
