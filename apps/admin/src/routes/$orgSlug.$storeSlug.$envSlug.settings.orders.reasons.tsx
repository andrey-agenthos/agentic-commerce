import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { ReturnReasonsPage, reasonMessages } from '../features/orders';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/orders/reasons')({
  staticData: { title: reasonMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'returns:read', reasonMessages.title),
  component: ReturnReasonsPage,
});
