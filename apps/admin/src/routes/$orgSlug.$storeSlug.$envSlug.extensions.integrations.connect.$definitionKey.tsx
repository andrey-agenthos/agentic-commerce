import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  ConnectPage,
  integrationDefinitionQuery,
  integrationsMessages,
} from '../features/integrations';

export const Route = createFileRoute(
  '/$orgSlug/$storeSlug/$envSlug/extensions/integrations/connect/$definitionKey',
)({
  staticData: { title: integrationsMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'integrations:write', integrationsMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(
      integrationDefinitionQuery(context.api, context.environmentId, params.definitionKey),
    ),
  component: ConnectPage,
});
