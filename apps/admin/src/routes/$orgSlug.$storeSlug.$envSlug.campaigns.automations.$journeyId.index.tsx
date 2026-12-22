import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { AutomationEditorPage, editorMessages } from '../features/automations';
import { technicalDetailsQuery } from '../shared/preferences';

export const Route = createFileRoute(
  '/$orgSlug/$storeSlug/$envSlug/campaigns/automations/$journeyId/',
)({
  staticData: { title: editorMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'automations:read', editorMessages.title),
  loader: ({ context }) =>
    context.queryClient.query(technicalDetailsQuery(context.api, context.environmentId)),
  component: AutomationEditorPage,
});
