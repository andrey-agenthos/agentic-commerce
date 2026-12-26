import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { TransfersPage, transferMessages } from '../features/inventory';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/inventory/transfers')({
  validateSearch: listSearchSchema,
  staticData: { title: transferMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'inventory:read', transferMessages.title),
  component: TransfersPage,
});
