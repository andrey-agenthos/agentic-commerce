import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { AutomationResultsPage, resultsMessages } from '../features/results';
import { technicalDetailsQuery } from '../shared/preferences';

export const Route = createFileRoute(
  '/$orgSlug/$storeSlug/$envSlug/campaigns/automations/$journeyId/results',
)({
  staticData: { title: resultsMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'automations:read', resultsMessages.title),
  loader: ({ context }) =>
    context.queryClient.query(technicalDetailsQuery(context.api, context.environmentId)),
  component: AutomationResultsPage,
});
