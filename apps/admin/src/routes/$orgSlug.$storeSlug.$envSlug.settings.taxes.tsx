import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  TaxesPage,
  taxClassesQuery,
  taxesSearchSchema,
  taxMessages,
  taxRatesQuery,
} from '../features/taxes';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/taxes')({
  validateSearch: taxesSearchSchema,
  staticData: { title: taxMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'taxes:read', taxMessages.title),
  loader: async ({ context }) => {
    await Promise.all([
      context.queryClient.query(taxClassesQuery(context.api, context.environmentId)),
      context.queryClient.query(taxRatesQuery(context.api, context.environmentId)),
    ]);
  },
  component: TaxesPage,
});
