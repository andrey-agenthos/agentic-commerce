import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { requirePermission } from '../app/require-permission';
import { TaxesPage, taxClassesQuery, taxMessages, taxRatesQuery } from '../features/taxes';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/taxes')({
  validateSearch: z.object({
    tab: z.enum(['classes', 'rates', 'simulator']).catch('classes'),
  }),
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
