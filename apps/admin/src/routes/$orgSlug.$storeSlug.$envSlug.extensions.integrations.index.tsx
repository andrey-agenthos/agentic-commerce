import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  IntegrationsPage,
  integrationsMessages,
  integrationsSearchSchema,
} from '../features/integrations';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/extensions/integrations/')({
  validateSearch: integrationsSearchSchema,
  staticData: { title: integrationsMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'integrations:read', integrationsMessages.title),
  component: IntegrationsPage,
});
