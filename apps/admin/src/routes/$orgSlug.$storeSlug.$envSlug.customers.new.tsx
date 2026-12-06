import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { CustomerCreatePage, customersMessages } from '../features/customers';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/customers/new')({
  staticData: { title: customersMessages.createTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'customers:write', customersMessages.createTitle),
  component: CustomerCreatePage,
});
