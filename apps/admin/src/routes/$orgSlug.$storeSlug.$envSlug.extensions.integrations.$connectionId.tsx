import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  ConnectionPage,
  connectionTabSchema,
  integrationConnectionQuery,
  integrationDefinitionQuery,
  integrationsMessages,
} from '../features/integrations';

export const Route = createFileRoute(
  '/$orgSlug/$storeSlug/$envSlug/extensions/integrations/$connectionId',
)({
  validateSearch: connectionTabSchema,
  staticData: { title: integrationsMessages.detailTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'integrations:read', integrationsMessages.title),
  loader: async ({ context, params }) => {
    const connection = await context.queryClient.query(
      integrationConnectionQuery(context.api, context.environmentId, params.connectionId),
    );
    await context.queryClient.query(
      integrationDefinitionQuery(context.api, context.environmentId, connection.definition_key),
    );
  },
  component: ConnectionPage,
});
