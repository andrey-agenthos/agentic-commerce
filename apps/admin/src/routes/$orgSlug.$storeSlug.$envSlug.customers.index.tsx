import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { CustomersPage, customersMessages } from '../features/customers';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/customers/')({
  validateSearch: listSearchSchema,
  staticData: { title: customersMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'customers:read', customersMessages.title),
  component: CustomersPage,
});
