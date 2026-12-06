import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { AdjustPage, inventoryMessages } from '../features/inventory';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/inventory/adjust')({
  staticData: { title: inventoryMessages.adjust.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'inventory:adjust', inventoryMessages.adjust.title),
  component: AdjustPage,
});
