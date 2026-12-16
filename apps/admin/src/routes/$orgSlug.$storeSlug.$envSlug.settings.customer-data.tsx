import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { requirePermission } from '../app/require-permission';
import {
  CustomerDataPage,
  attributeDefinitionsQuery,
  customerDataMessages,
  eventDefinitionsQuery,
} from '../features/customer-data';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/customer-data')({
  validateSearch: z.object({
    tab: z.enum(['attributes', 'events']).catch('attributes'),
    kind: z
      .enum(['behavioural', 'page', 'domain_projection', 'custom'])
      .optional()
      .catch(undefined),
    q: z.string().max(100).optional().catch(undefined),
  }),
  staticData: { title: customerDataMessages.title },
  loaderDeps: ({ search }) => search,
  beforeLoad: ({ context }) =>
    requirePermission(context, 'automations:read', customerDataMessages.title),
  loader: async ({ context, deps }) => {
    await (deps.tab === 'events'
      ? context.queryClient.query(
          eventDefinitionsQuery(context.api, context.environmentId, {
            kind: deps.kind,
            search: deps.q,
          }),
        )
      : context.queryClient.query(attributeDefinitionsQuery(context.api, context.environmentId)));
  },
  component: CustomerDataPage,
});
