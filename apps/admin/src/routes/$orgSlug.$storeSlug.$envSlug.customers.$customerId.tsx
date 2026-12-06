import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { CustomerPage, customersMessages, customerQuery } from '../features/customers';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/customers/$customerId')({
  staticData: { title: customersMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'customers:read', customersMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(customerQuery(context.api, context.environmentId, params.customerId)),
  component: CustomerPage,
});
