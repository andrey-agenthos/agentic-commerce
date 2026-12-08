import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  CustomerGroupsPage,
  customerGroupsMessages,
  customerGroupsQuery,
} from '../features/customer-groups';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/customer-groups/')({
  staticData: { title: customerGroupsMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'customers:read', customerGroupsMessages.title),
  loader: ({ context }) =>
    context.queryClient.query(customerGroupsQuery(context.api, context.environmentId)),
  component: CustomerGroupsPage,
});
